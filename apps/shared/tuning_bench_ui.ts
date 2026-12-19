/**
 * Banc de réglage : un jeu de gains, deux appareils, décollage et retour (fiche 87). Toute la physique vient de @projetfusee/analysis (tuning_bench.ts) ;
 * ce module ne fait que des champs, des boutons, un tableau de critères et des courbes SVG.
 */
import { flightPointLabel, flightPointSourceLabel, CHALLENGES, EXPERIENCES, HYPOTHESES, solutionSetting, experienceSetup, defaultGains, defaultLanding, hypothesesFor, runAscentBench, decodeBenchSetting, encodeBenchSetting, GAIN_MAP_MULTIPLIERS, LANDING_MAP_MULTIPLIERS, runReturnBench, type BenchCriterion, type GainMap, type LandingMap, type SensitivityRow, type RobustnessReport, type BenchGains, type BenchLandingParams, type BenchOptions, type BenchVehicleId } from '@projetfusee/analysis';
import { getLang, tr } from '@projetfusee/specs';
import { enhanceRail, type RailController } from './swipe_ui.js';
import { BENCH_DATA } from './bench_data.js';
import type { BenchTask } from './bench_worker.js';

void HYPOTHESES;
const DATA = BENCH_DATA;

const GAIN_FIELDS: Array<{ key: keyof BenchGains; label: string; step: number; unit: string }> = [
  { key: 'kp', label: tr('kp (gain de position)', 'kp (position gain)'), step: 0.05, unit: '' },
  { key: 'kd', label: tr('kd (gain de vitesse)', 'kd (rate gain)'), step: 0.05, unit: '' },
  { key: 'ki', label: tr('ki (intégrale)', 'ki (integral)'), step: 0.01, unit: '' },
  { key: 'notchF0Hz', label: tr('coupe-bande f₀', 'notch filter f₀'), step: 0.05, unit: 'Hz' },
  { key: 'notchZetaDen', label: tr('coupe-bande ζ_d', 'notch filter ζ_d'), step: 0.05, unit: '' },
  { key: 'windMS', label: tr('vent moyen de surface (arrière)', 'mean surface wind (tailwind)'), step: 1, unit: 'm/s' },
];
const LAND_FIELDS: Array<{ key: keyof BenchLandingParams; label: string; step: number; unit: string }> = [
  { key: 'corridorFrac', label: tr("corridor d'allumage", 'ignition corridor'), step: 0.05, unit: '' },
  { key: 'gateAltM', label: tr('porte terminale', 'terminal gate'), step: 5, unit: 'm' },
  { key: 'maxTiltDeg', label: tr('inclinaison maximale', 'maximum tilt'), step: 2, unit: '°' },
  { key: 'lateralLeadS', label: tr('anticipation latérale', 'lateral lead'), step: 0.2, unit: 's' },
  { key: 'windHorizontalMS', label: tr('vent horizontal', 'horizontal wind'), step: 1, unit: 'm/s' },
];


let worker: Worker | null = null;
let nextId = 1;
type DistributiveOmit<T, K extends keyof T> = T extends unknown ? Omit<T, K> : never;
/** Lance une tâche lourde dans le Web Worker (l'interface reste fluide) avec progression éventuelle. */
function inWorker<T>(task: DistributiveOmit<BenchTask, 'id'>, onProgress?: (p: number) => void): Promise<T> {
  if (!worker) worker = new Worker(new URL('./bench_worker.ts', import.meta.url), { type: 'module', name: getLang() });
  const id = nextId++;
  const w = worker;
  return new Promise<T>((resolve, reject) => {
    const h = (e: MessageEvent<{ id: number; progress?: number; result?: T; error?: string }>): void => {
      if (e.data.id !== id) return;
      if (e.data.progress !== undefined) { onProgress?.(e.data.progress); return; }
      w.removeEventListener('message', h);
      if (e.data.error) reject(new Error(e.data.error)); else resolve(e.data.result as T);
    };
    w.addEventListener('message', h);
    w.postMessage({ ...task, id });
  });
}

const vehLabel = (v: string): string => (v === 'micro' ? tr('micro-lanceur', 'micro-launcher') : 'Falcon 9');
const kindLabel = (k: string): string => (k === 'decollage' ? tr('décollage', 'liftoff') : k === 'retour' ? tr('retour', 'return') : k);
const okLabel = (ok: boolean): string => (ok ? tr('conforme', 'compliant') : tr('hors critères', 'out of criteria'));
const esc = (s: string) => s.replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c]!);

function chart(title: string, x: number[], series: Array<{ name: string; y: number[]; color: string }>, xLabel: string): string {
  const W = 420; const H = 170; const m = { l: 44, r: 8, t: 22, b: 24 };
  if (x.length < 2) return `<div class="bench-chart"><b>${esc(title)}</b><div>${tr('pas de données', 'no data')}</div></div>`;
  const xs = [Math.min(...x), Math.max(...x)];
  const all = series.flatMap((s) => s.y.filter(Number.isFinite));
  let lo = Math.min(...all); let hi = Math.max(...all); if (hi - lo < 1e-9) { hi = lo + 1; }
  const px = (v: number) => m.l + ((v - xs[0]!) / (xs[1]! - xs[0]! || 1)) * (W - m.l - m.r);
  const py = (v: number) => H - m.b - ((v - lo) / (hi - lo)) * (H - m.t - m.b);
  const paths = series.map((s) => `<polyline fill="none" stroke="${s.color}" stroke-width="1.6" points="${x.map((xv, i) => `${px(xv).toFixed(1)},${py(s.y[i]!).toFixed(1)}`).join(' ')}"/>`).join('');
  const legend = series.map((s, i) => `<text x="${m.l + 4 + i * 110}" y="12" fill="${s.color}" font-size="10">${esc(s.name)}</text>`).join('');
  return `<div class="bench-chart"><b>${esc(title)}</b><svg viewBox="0 0 ${W} ${H}" width="100%" role="img"><rect x="${m.l}" y="${m.t}" width="${W - m.l - m.r}" height="${H - m.t - m.b}" fill="none" stroke="#2b3a55"/><text x="4" y="${py(hi) + 4}" fill="#8ea1be" font-size="9">${hi.toFixed(1)}</text><text x="4" y="${py(lo)}" fill="#8ea1be" font-size="9">${lo.toFixed(1)}</text><text x="${W / 2 - 20}" y="${H - 6}" fill="#8ea1be" font-size="9">${esc(xLabel)}</text>${paths}${legend}</svg></div>`;
}

function criteriaTable(cs: BenchCriterion[]): string {
  return `<table class="bench-table"><thead><tr><th>${tr('Critère', 'Criterion')}</th><th>${tr('Mesure', 'Measured')}</th><th>${tr('Limite', 'Limit')}</th><th></th></tr></thead><tbody>${cs.map((c) => `<tr><td>${esc(c.label)}</td><td>${esc(c.value)}</td><td>${esc(c.limit)}</td><td><span class="badge ${c.ok ? 'ok' : 'err'}">${c.ok ? 'ok' : tr('hors critère', 'out of criterion')}</span></td></tr>`).join('')}</tbody></table>`;
}


let animTimer: number | null = null;
const stopAnimation = (): void => { if (animTimer !== null) window.clearInterval(animTimer); animTimer = null; };

/** Animation 2D du retour : trajectoire (écart à la cible, altitude) et fusée orientée avec sa flamme ; curseur de temps. */
function mountReturnAnimation(host: HTMLElement, r: ReturnType<typeof runReturnBench>, stageLengthM: number): void {
  const W = 420; const H = 300;
  host.innerHTML = `<canvas width="${W}" height="${H}" style="width:100%;max-width:${W}px;background:#0b101b;border:1px solid #2b3a55;border-radius:8px"></canvas><div style="display:flex;gap:8px;align-items:center;margin-top:4px"><button class="bench-btn" id="anim-play">▶ ${tr('Rejouer', 'Replay')}</button><input type="range" id="anim-t" min="0" max="${Math.max(r.t.length - 1, 1)}" value="0" style="flex:1"/><span id="anim-lab" style="font-size:.75rem;color:var(--muted)"></span></div>`;
  const cv = host.querySelector('canvas') as HTMLCanvasElement; const ctx = cv.getContext('2d')!;
  const slider = host.querySelector('#anim-t') as HTMLInputElement; const lab = host.querySelector('#anim-lab') as HTMLElement;
  const xs = r.xM; const zs = r.zKm.map((z) => z * 1000);
  const xMin = Math.min(...xs, -50); const xMax = Math.max(...xs, 50); const zMax = Math.max(...zs, 100);
  const px = (x: number) => 24 + ((x - xMin) / (xMax - xMin || 1)) * (W - 48);
  const py = (z: number) => H - 26 - (z / zMax) * (H - 50);
  const draw = (i: number): void => {
    ctx.clearRect(0, 0, W, H);
    ctx.strokeStyle = '#2b3a55'; ctx.beginPath(); ctx.moveTo(10, H - 26); ctx.lineTo(W - 10, H - 26); ctx.stroke();
    ctx.fillStyle = '#34d399'; ctx.fillRect(px(-25), H - 28, px(25) - px(-25), 4);
    ctx.strokeStyle = '#38bdf8'; ctx.lineWidth = 1.2; ctx.beginPath(); xs.forEach((x, k) => { const X = px(x); const Y = py(zs[k]!); if (k === 0) ctx.moveTo(X, Y); else ctx.lineTo(X, Y); }); ctx.stroke();
    const k = Math.min(i, xs.length - 1); const X = px(xs[k]!); const Y = py(zs[k]!);
    const th = r.thetaRad[k]!; const len = Math.max(14, Math.min(40, stageLengthM * 1.1));
    ctx.save(); ctx.translate(X, Y); ctx.rotate(th); ctx.fillStyle = '#e6edf7'; ctx.fillRect(-3, -len / 2, 6, len);
    if (r.throttle[k]! > 0.01) { ctx.fillStyle = '#fbbf24'; ctx.beginPath(); ctx.moveTo(-3, len / 2); ctx.lineTo(3, len / 2); ctx.lineTo(0, len / 2 + 8 + 22 * r.throttle[k]!); ctx.closePath(); ctx.fill(); }
    ctx.restore();
    lab.textContent = tr(`t = ${r.t[k]!.toFixed(1)} s · altitude ${zs[k]!.toFixed(0)} m · écart ${xs[k]!.toFixed(0)} m`, `t = ${r.t[k]!.toFixed(1)} s · altitude ${zs[k]!.toFixed(0)} m · offset ${xs[k]!.toFixed(0)} m`);
  };
  stopAnimation();
  slider.oninput = () => draw(Number(slider.value));
  (host.querySelector('#anim-play') as HTMLButtonElement).onclick = () => { stopAnimation(); let i = 0; animTimer = window.setInterval(() => { slider.value = String(i); draw(i); i += Math.max(1, Math.floor(r.t.length / 160)); if (i >= r.t.length) { stopAnimation(); draw(r.t.length - 1); } }, 40); };
  draw(r.t.length - 1); slider.value = String(r.t.length - 1);
}

export function mountTuningBench(root: HTMLElement, badge: HTMLElement): void {
  let veh: BenchVehicleId = 'micro';
  let gains: BenchGains = defaultGains(veh);
  let land: BenchLandingParams = defaultLanding(veh);
  const state: { asc: string; ret: string; rob: string } = { asc: '', ret: '', rob: '' };
  let lastReturn: { r: ReturnType<typeof runReturnBench>; lengthM: number } | null = null;
  let useSensor = false; let sensor = { gyroNoiseRadS: 0.002, attNoiseRad: 0.0005, delayMs: 20 };
  let useFail = false; let fail = { tS: 60, thrustFraction: 8 / 9 };
  let useServo = false; let servoHz = 6; let groundGuid = false;
  interface Saved { name: string; opts?: string; veh: BenchVehicleId; gains: BenchGains; land: BenchLandingParams; asc?: { ok: boolean; alt: number; maxQ: number; maxAlpha: number; maxBeta: number; marginsOk: string }; ret?: { ok: boolean; outcome: string; v: number; vlat: number; x: number } }
  let saved: Saved[] = [];
  try { saved = JSON.parse(localStorage.getItem('fusee-banc-reglages') ?? '[]') as Saved[]; } catch { saved = []; }
  const persist = (): void => { try { localStorage.setItem('fusee-banc-reglages', JSON.stringify(saved)); } catch { /* stockage indisponible */ } };
  const persistState = (): void => { try { localStorage.setItem('fusee-banc-etat', encodeBenchSetting({ veh, gains, land, options: options() })); } catch { /* stockage indisponible */ } };
  let last: { asc?: Saved['asc']; ret?: Saved['ret'] } = {};
  let wins: Record<string, boolean> = {}; let challengeMsg: Record<string, string> = {};
  try { wins = JSON.parse(localStorage.getItem('fusee-banc-defis') ?? '{}') as Record<string, boolean>; } catch { wins = {}; }
  let sens: SensitivityRow[] | null = null; let sensVeh: BenchVehicleId | null = null;
  let landMap: LandingMap | null = null; let landMapVeh: BenchVehicleId | null = null;
  let gainMap: GainMap | null = null; let mapVeh: BenchVehicleId | null = null; let mapProgress = '';
  // Téléphone : parcours en cartes balayables ou en liste (préférence mémorisée) ; carte active = dernière expérience lancée.
  let expMode: 'cards' | 'list' = 'cards';
  try { if (localStorage.getItem('fusee-banc-parcours') === 'list') expMode = 'list'; } catch { /* stockage indisponible */ }
  let activeExp = 0; let railCtl: RailController | null = null;
  let lastSeries: { name: string; header: string[]; rows: number[][] } | null = null;
  const download = (name: string, text: string, mime: string): void => { const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([text], { type: mime })); a.download = name; a.click(); URL.revokeObjectURL(a.href); };
  const options = (): BenchOptions => ({ sensor: useSensor ? sensor : null, engineFailure: useFail && veh === 'falcon9' ? fail : null, servoBandwidthHz: useServo ? servoHz : null, groundGuidance: groundGuid });

  const mapHtml = (): string => {
    if (!gainMap || mapVeh !== veh) return `<p style="font-size:.8rem;color:var(--muted)">${esc(mapProgress)}${tr('La carte rejoue le décollage (80 s) pour 49 couples (kp × a, kd × b) et colore chaque case : <b style="color:#34d399">conforme</b>, <b style="color:#fbbf24">fragile</b> (vole mais un critère, souvent les marges, est hors limites), <b style="color:#f87171">bascule</b>. Cliquez une case pour appliquer ses gains.', 'The map replays the liftoff (80 s) for 49 pairs (kp × a, kd × b) and colours each cell: <b style="color:#34d399">compliant</b>, <b style="color:#fbbf24">fragile</b> (flies but one criterion, often the margins, is out of limits), <b style="color:#f87171">tumbles</b>. Click a cell to apply its gains.')}</p>`;
    const col = { conforme: '#34d399', fragile: '#fbbf24', bascule: '#f87171' } as const;
    const head = `<tr><th>${tr('kd ↓ / kp →', 'kd ↓ / kp →')}</th>${gainMap.kpMult.map((a) => `<th>×${a}</th>`).join('')}</tr>`;
    const body = gainMap.cells.map((row, i) => `<tr><th>×${gainMap!.kdMult[i]}</th>${row.map((c) => `<td data-kp="${c.kp}" data-kd="${c.kd}" title="kp ${c.kp.toFixed(2)} · kd ${c.kd.toFixed(2)} · α ${c.alphaDeg.toFixed(1)}° · ${c.altKm.toFixed(1)} km · ${tr('marges', 'margins')} ${c.marginsOk}" style="background:${col[c.state]};cursor:pointer;text-align:center;min-width:34px;color:#06101e;font-weight:700">${c.state === 'conforme' ? '✓' : c.state === 'fragile' ? '~' : '✕'}</td>`).join('')}</tr>`).join('');
    return `<div><span class="badge ok">${tr(`${gainMap.nConforme} conformes`, `${gainMap.nConforme} compliant`)}</span> <span class="badge warn">${tr(`${gainMap.nFragile} fragiles`, `${gainMap.nFragile} fragile`)}</span> <span class="badge err">${tr(`${gainMap.nBascule} basculent`, `${gainMap.nBascule} tumble`)}</span></div><table class="bench-table" id="bench-map-table">${head}${body}</table>`;
  };
  const challengesHtml = (): string => `<p style="font-size:.78rem;color:var(--muted)">${tr(`Chaque défi fixe une condition dure. Réglez les gains ou la loi d'atterrissage, puis « Tester mon réglage ». Les défis <b>ouverts</b> n'ont aucune solution connue : à vous de les battre. ${Object.values(wins).filter(Boolean).length}/${CHALLENGES.length} réussis.`, `Each challenge sets a hard condition. Tune the gains or the landing law, then “Test my tuning”. <b>Open</b> challenges have no known solution: it is up to you to beat them. ${Object.values(wins).filter(Boolean).length}/${CHALLENGES.length} passed.`)}</p>${CHALLENGES.map((c) => `<details class="bench-exp"><summary><b>${esc(c.titre)}</b> <small>(${vehLabel(c.veh)}, ${kindLabel(c.kind)}${c.ouvert ? tr(', ouvert', ', open') : ''})</small> ${wins[c.id] ? `<span class="badge ok">${tr('réussi', 'passed')}</span>` : ''}</summary><p style="font-size:.8rem">${esc(c.enonce)}</p><p style="font-size:.78rem;color:var(--muted)"><b>${tr('Indice\u00a0:', 'Hint:')}</b> ${esc(c.indice)}</p><button class="bench-btn" data-ch="${c.id}">▶ ${tr('Tester mon réglage', 'Test my tuning')}</button>${c.solution ? `<button class="bench-btn" data-sol="${c.id}">💡 ${tr('Appliquer la solution connue', 'Apply the known solution')}</button>` : ''}<div style="font-size:.8rem;margin-top:4px">${esc(challengeMsg[c.id] ?? '')}</div></details>`).join('')}`;
  const sensHtml = (): string => {
    if (!sens || sensVeh !== veh) return `<p style="font-size:.8rem;color:var(--muted)">${tr('Rejoue le réglage par défaut avec deux valeurs de chaque hypothèse sans source (une basse, une haute) et classe les hypothèses par effet mesuré : celles du haut sont à sourcer en priorité. 9 hypothèses, ≈ 6 s.', 'Replays the default tuning with two values of each unsourced assumption (one low, one high) and ranks the assumptions by measured effect: those at the top should be sourced first. 9 assumptions, ≈ 6 s.')}</p>`;
    const mx = Math.max(1, ...sens.map((r) => r.impact));
    return `<table class="bench-table"><thead><tr><th>${tr('Hypothèse', 'Assumption')}</th><th>${tr('Valeur basse', 'Low value')}</th><th>${tr('Valeur haute', 'High value')}</th><th>${tr('Effet', 'Effect')}</th></tr></thead><tbody>${sens.map((r) => `<tr><td>${esc(r.label)}<br><small>${kindLabel(r.kind)} · ${esc(r.keyLabel)}</small></td><td>${esc(r.lowLabel)}${tr(' :', ':')} <span class="badge ${r.lowOk ? 'ok' : 'err'}">${r.lowOk ? 'ok' : tr('hors critère', 'out of criterion')}</span> ${r.lowKey.toFixed(2)}</td><td>${esc(r.highLabel)}${tr(' :', ':')} <span class="badge ${r.highOk ? 'ok' : 'err'}">${r.highOk ? 'ok' : tr('hors critère', 'out of criterion')}</span> ${r.highKey.toFixed(2)}</td><td><div style="background:#22304a;border-radius:4px;width:140px"><div style="background:${r.flips ? '#f87171' : '#38bdf8'};height:10px;border-radius:4px;width:${Math.min(100, (100 * r.impact) / mx).toFixed(0)}%"></div></div><small>${r.impact.toFixed(2)}${r.flips ? tr(` · ${r.flips} verdict${r.flips > 1 ? 's' : ''} change${r.flips > 1 ? 'nt' : ''}`, ` · ${r.flips} verdict${r.flips > 1 ? 's' : ''} change${r.flips > 1 ? '' : 's'}`) : ''}</small></td></tr>`).join('')}</tbody></table>`;
  };
  const landMapHtml = (): string => {
    if (!landMap || landMapVeh !== veh) return `<p style="font-size:.8rem;color:var(--muted)">${tr('La carte rejoue le retour (nominal, vent −2 et +2 m/s) pour 25 couples (inclinaison maximale × a, anticipation × b) : <b style="color:#34d399">3/3</b> posés, <b style="color:#fbbf24">1 à 2</b>, <b style="color:#f87171">0</b>. Cliquez une case pour appliquer ses paramètres.', 'The map replays the return (nominal, wind −2 and +2 m/s) for 25 pairs (maximum tilt × a, lead × b): <b style="color:#34d399">3/3</b> landed, <b style="color:#fbbf24">1 to 2</b>, <b style="color:#f87171">0</b>. Click a cell to apply its parameters.')}</p>`;
    const col = (n: number, t: number) => (n === t ? '#34d399' : n > 0 ? '#fbbf24' : '#f87171');
    const head = `<tr><th>${tr('anticipation ↓ / inclinaison →', 'lead ↓ / tilt →')}</th>${landMap.tiltMult.map((a) => `<th>×${a}</th>`).join('')}</tr>`;
    const body = landMap.cells.map((row, i) => `<tr><th>×${landMap!.leadMult[i]}</th>${row.map((c) => `<td data-tilt="${c.maxTiltDeg}" data-lead="${c.lateralLeadS}" title="${tr(`inclinaison ${c.maxTiltDeg.toFixed(1)}° · anticipation ${c.lateralLeadS.toFixed(2)} s · ${c.nPose}/${c.nCases} posés · vitesse latérale nominale ${c.vLatNominalMS.toFixed(2)} m/s`, `tilt ${c.maxTiltDeg.toFixed(1)}° · lead ${c.lateralLeadS.toFixed(2)} s · ${c.nPose}/${c.nCases} landed · nominal lateral speed ${c.vLatNominalMS.toFixed(2)} m/s`)}" style="background:${col(c.nPose, c.nCases)};cursor:pointer;text-align:center;min-width:34px;color:#06101e;font-weight:700">${c.nPose}/${c.nCases}</td>`).join('')}</tr>`).join('');
    return `<div><span class="badge ok">${tr(`${landMap.nAll} cases 3/3`, `${landMap.nAll} cells 3/3`)}</span> <span class="badge warn">${tr(`${landMap.nSome} partielles`, `${landMap.nSome} partial`)}</span> <span class="badge err">${tr(`${landMap.nNone} échecs`, `${landMap.nNone} failures`)}</span></div><table class="bench-table" id="bench-lmap-table">${head}${body}</table>`;
  };
  const render = (): void => {
    railCtl?.destroy(); railCtl = null;
    const hyp = hypothesesFor(veh);
    root.innerHTML = `
      <style>
        .bench-grid{display:grid;grid-template-columns:minmax(260px,320px) 1fr;gap:16px}.bench-grid>*{min-width:0}.bench-card{min-width:0}.bench-chart svg,.bench-card svg,.bench-card canvas{max-width:100%;height:auto}
        .bench-card{background:rgba(20,30,48,.8);border:1px solid #2b3a55;border-radius:10px;padding:12px;margin-bottom:12px}
        .bench-card h3{margin:0 0 8px;color:var(--accent)}
        .bench-row{display:flex;justify-content:space-between;align-items:center;gap:8px;margin:5px 0;font-size:.85rem}
        .bench-row input[type=number]{width:84px}
        .bench-table{width:100%;border-collapse:collapse;font-size:.82rem}
        .bench-table td,.bench-table th{padding:4px 6px;border-bottom:1px solid #22304a;text-align:left}
        .bench-charts{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(300px,100%),1fr));gap:10px;margin-top:10px}
        .bench-chart b{font-size:.8rem}
        .bench-hyp td{font-size:.74rem;vertical-align:top}
        .bench-exp{border:1px solid #22304a;border-radius:8px;padding:6px 10px;margin:6px 0}
        .bench-exp summary{cursor:pointer}
        @media (max-width: 860px){.bench-grid{grid-template-columns:1fr}.bench-grid>:nth-child(2){order:-1}
          .bench-btn{min-height:44px;padding:10px 14px}.bench-card select,.bench-row input[type=number]{min-height:44px;font-size:16px}.bench-row{min-height:44px}.bench-row input[type=checkbox]{width:24px;height:24px;vertical-align:middle;margin-right:6px}.bench-row label{display:flex;align-items:center}.bench-exp summary{min-height:44px;display:flex;align-items:center}
          .bench-card [id$="-out"]{max-width:100%;overflow-x:auto;-webkit-overflow-scrolling:touch}.bench-table{-webkit-overflow-scrolling:touch}.bench-charts{grid-template-columns:minmax(0,1fr)}
          .exp-toggle{display:flex;gap:6px;margin:6px 0}.exp-toggle button{flex:1;min-height:44px;border-radius:8px;border:1px solid #2b3a55;background:transparent;color:var(--muted);font-size:.85rem}.exp-toggle button[aria-pressed=true]{border-color:var(--accent);color:var(--accent);background:rgba(56,189,248,.12)}
          [data-mode=cards] .exp-cards{display:block}[data-mode=cards] .exp-list{display:none}
          .exp-card{border:1px solid #2b3a55;border-radius:12px;padding:12px;background:rgba(10,18,32,.7);display:flex;flex-direction:column;gap:6px}.exp-card.active{border-color:var(--accent);box-shadow:0 0 0 1px var(--accent)}
          .exp-num{font-size:.72rem;color:var(--muted)}.exp-card h4{margin:0;font-size:.95rem}.exp-meta{font-size:.75rem;color:var(--accent)}.exp-desc{margin:0;font-size:.8rem;color:var(--muted);display:-webkit-box;-webkit-line-clamp:4;-webkit-box-orient:vertical;overflow:hidden}.exp-run{width:100%;margin:6px 0 0;min-height:48px;font-weight:700;background:rgba(56,189,248,.12)}}
        @media (max-width: 860px) and (prefers-reduced-motion: no-preference){.exp-card{transition:border-color .2s}}
        @media (max-width: 860px){.bench-row input[type=number]{width:96px}.bench-table{display:block;overflow-x:auto}.bench-btn{margin-bottom:6px;white-space:normal}.bench-card{overflow-x:auto;max-width:100%}.bench-row label{flex:1;min-width:0}}
        .exp-toggle,.exp-cards{display:none}
        .bench-btn{padding:8px 14px;border-radius:8px;border:1px solid var(--accent);background:transparent;color:var(--accent);cursor:pointer;margin-right:8px}
      </style>
      <div class="bench-grid">
        <div>
          <div class="bench-card"><h3>${tr('Appareil', 'Vehicle')}</h3>
            <select id="bench-veh"><option value="micro" ${veh === 'micro' ? 'selected' : ''}>${tr('Micro-lanceur (19 m, hypothèses de retour)', 'Micro-launcher (19 m, return assumptions)')}</option><option value="falcon9" ${veh === 'falcon9' ? 'selected' : ''}>Falcon 9 Block 5</option></select>
            <div style="margin-top:8px"><button class="bench-btn" id="bench-reset">${tr('Valeurs par défaut', 'Default values')}</button><button class="bench-btn" id="bench-link">🔗 ${tr('Copier le lien de ce réglage', 'Copy the link to this tuning')}</button></div>
          </div>
          <div class="bench-card"><h3>${tr('Décollage : gains', 'Liftoff: gains')}</h3>${GAIN_FIELDS.map((f) => `<div class="bench-row"><label>${f.label}${f.unit ? ` [${f.unit}]` : ''}</label><input type="number" step="${f.step}" data-g="${f.key}" value="${gains[f.key]}"/></div>`).join('')}
            <button class="bench-btn" id="bench-asc">▶ ${tr('Lancer le décollage (100 s)', 'Run the liftoff (100 s)')}</button><button class="bench-btn" id="bench-rob-asc">🧪 ${tr('Robustesse', 'Robustness')}</button></div>
          <div class="bench-card"><h3>${tr('Options (désactivées par défaut)', 'Options (off by default)')}</h3>
            <label class="bench-row"><span><input type="checkbox" id="opt-sensor" ${useSensor ? 'checked' : ''}/> ${tr('capteur réaliste', 'realistic sensor')}</span></label>
            ${useSensor ? `<div class="bench-row"><label>${tr('bruit gyro [rad/s]', 'gyro noise [rad/s]')}</label><input type="number" step="0.001" data-s="gyroNoiseRadS" value="${sensor.gyroNoiseRadS}"/></div><div class="bench-row"><label>${tr('bruit attitude [rad]', 'attitude noise [rad]')}</label><input type="number" step="0.0005" data-s="attNoiseRad" value="${sensor.attNoiseRad}"/></div><div class="bench-row"><label>${tr('retard [ms]', 'delay [ms]')}</label><input type="number" step="10" data-s="delayMs" value="${sensor.delayMs}"/></div>` : ''}
            <label class="bench-row"><span><input type="checkbox" id="opt-fail" ${useFail ? 'checked' : ''} ${veh === 'falcon9' ? '' : 'disabled'}/> ${tr("panne d'un moteur sur neuf (Falcon 9)", 'failure of one engine out of nine (Falcon 9)')}</span></label>
            ${useFail && veh === 'falcon9' ? `<div class="bench-row"><label>${tr('à t = [s]', 'at t = [s]')}</label><input type="number" step="5" data-f="tS" value="${fail.tS}"/></div>` : ''}
 <label class="bench-row"><span><input type="checkbox" id="opt-ground" ${groundGuid ? 'checked' : ''}/> ${tr('guidage sur la vitesse SOL (ancien ; micro-lanceur)', 'guidance on GROUND speed (legacy; micro-launcher)')}</span></label>
            <label class="bench-row"><span><input type="checkbox" id="opt-servo" ${useServo ? 'checked' : ''}/> ${tr('servo de type hydraulique (hypothèse)', 'hydraulic-type servo (assumption)')}</span></label>
            ${useServo ? `<div class="bench-row"><label>${tr('bande [Hz]', 'bandwidth [Hz]')}</label><input type="number" step="0.5" data-h="servo" value="${servoHz}"/></div>` : ''}
          </div>
          <div class="bench-card"><h3>${tr("Retour : loi d'atterrissage", 'Return: landing law')}</h3>${LAND_FIELDS.map((f) => `<div class="bench-row"><label>${f.label}${f.unit ? ` [${f.unit}]` : ''}</label><input type="number" step="${f.step}" data-l="${f.key}" value="${land[f.key]}"/></div>`).join('')}
            <button class="bench-btn" id="bench-ret">▶ ${tr('Lancer le retour', 'Run the return')}</button><button class="bench-btn" id="bench-rob-ret">🧪 ${tr('Robustesse', 'Robustness')}</button></div>
        </div>
        <div>
          <div class="bench-card"><h3>${tr('Parcours pédagogique : 9 expériences', 'Learning path: 9 experiments')}</h3>
            <p style="font-size:.78rem;color:var(--muted)">${tr('Chaque bouton règle le banc, lance le calcul et dit quoi regarder. Les valeurs reviennent aux défauts avec « Valeurs par défaut ».', 'Each button sets up the bench, runs the computation and says what to look at. Values go back to defaults with “Default values”.')}</p>
            <div id="exp-block" data-mode="${expMode}">
              <div class="exp-toggle" role="group" aria-label="${tr('Affichage du parcours', 'Path display')}"><button type="button" data-expmode="cards" aria-pressed="${expMode === 'cards'}">${tr('Cartes', 'Cards')}</button><button type="button" data-expmode="list" aria-pressed="${expMode === 'list'}">${tr('Liste', 'List')}</button></div>
              <div class="exp-cards"><div class="card-rail" id="exp-rail" role="list" aria-label="${tr('Parcours pédagogique', 'Learning path')}">${EXPERIENCES.map((e, i) => `<article class="rail-card exp-card${i === activeExp ? ' active' : ''}" role="listitem" data-card="${i}"><span class="exp-num">${tr('Expérience', 'Experiment')} ${i + 1}/${EXPERIENCES.length}</span><h4>${esc(e.titre)}</h4><div class="exp-meta">${vehLabel(e.veh)} · ${kindLabel(e.lancer)}</div><p class="exp-desc">${esc(e.pourquoi)}</p><button type="button" class="bench-btn exp-run" data-exp="${i}">▶ ${tr("Lancer l'expérience", 'Run the experiment')}</button></article>`).join('')}</div></div>
              <div class="exp-list">${EXPERIENCES.map((e, i) => `<details class="bench-exp"><summary><b>${esc(e.titre)}</b> <small>(${vehLabel(e.veh)}, ${kindLabel(e.lancer)})</small></summary><p style="font-size:.8rem"><b>${tr('Pourquoi\u00a0:', 'Why:')}</b> ${esc(e.pourquoi)}</p><p style="font-size:.8rem"><b>${tr('À regarder\u00a0:', 'What to look at:')}</b> ${esc(e.regarder)}</p><button class="bench-btn" data-exp="${i}">▶ ${tr("Faire l'expérience", 'Run the experiment')}</button></details>`).join('')}</div>
            </div>
          </div>
          <div class="bench-card"><h3>${tr('Décollage', 'Liftoff')}</h3><div id="bench-asc-out">${state.asc || `<i>${tr('Lancez le décollage pour voir les courbes, les critères et les marges.', 'Run the liftoff to see the curves, the criteria and the margins.')}</i>`}</div></div>
          <div class="bench-card"><h3>${tr('Retour au sol', 'Return to the ground')}</h3><div id="bench-ret-out">${state.ret || `<i>${tr('Lancez le retour pour voir la trajectoire et les critères de pose.', 'Run the return to see the trajectory and the landing criteria.')}</i>`}</div></div>
          <div class="bench-card"><h3>${tr('Défis', 'Challenges')}</h3>${challengesHtml()}</div>
          <div class="bench-card"><h3>${tr('Quelles hypothèses comptent le plus ?', 'Which assumptions matter most?')}</h3><button class="bench-btn" id="bench-sens">🎯 ${tr('Classer les hypothèses', 'Rank the assumptions')}</button><div id="bench-sens-out" style="margin-top:6px">${sensHtml()}</div></div>
          <div class="bench-card"><h3>${tr('Carte des gains kp × kd (décollage)', 'Gain map kp × kd (liftoff)')}</h3><button class="bench-btn" id="bench-map">🗺 ${tr('Calculer la carte (≈ 15 s)', 'Compute the map (≈ 15 s)')}</button><div id="bench-map-out" style="margin-top:6px">${mapHtml()}</div></div>
          <div class="bench-card"><h3>${tr("Carte de la loi d'atterrissage (retour)", 'Landing law map (return)')}</h3><button class="bench-btn" id="bench-lmap">🗺 ${tr('Calculer la carte', 'Compute the map')}</button><div id="bench-lmap-out" style="margin-top:6px">${landMapHtml()}</div></div>
          <div class="bench-card"><h3>${tr('Robustesse du réglage', 'Tuning robustness')}</h3><div id="bench-rob-out">${state.rob || `<i>${tr('Le test de robustesse rejoue le réglage avec des écarts de gains, de retard, de coupe-bande, de vent, de masse, de poussée et de traînée, et dit combien de cas restent conformes.', 'The robustness test replays the tuning with offsets in gains, delay, notch filter, wind, mass, thrust and drag, and tells how many cases remain compliant.')}</i>`}</div></div>
          <div class="bench-card"><h3>${tr('Réglages gardés pour comparaison', 'Settings kept for comparison')} (${saved.length})</h3><div id="bench-compare-out"></div>
            <div><button class="bench-btn" id="bench-save">💾 ${tr('Garder ce réglage (avec ses derniers résultats)', 'Keep this tuning (with its latest results)')}</button><button class="bench-btn" id="bench-clear">${tr('Effacer la liste', 'Clear the list')}</button><button class="bench-btn" id="bench-export">⬇ ${tr('Exporter (JSON)', 'Export (JSON)')}</button><button class="bench-btn" id="bench-import">⬆ ${tr('Importer', 'Import')}</button><button class="bench-btn" id="bench-csv">⬇ ${tr('CSV du dernier calcul', 'CSV of the last computation')}</button><button class="bench-btn" id="bench-compare">📈 ${tr('Superposer sur les courbes (réglage courant + gardés du même appareil)', 'Overlay on the curves (current tuning + kept ones for the same vehicle)')}</button><input type="file" id="bench-file" accept="application/json" style="display:none"/></div>
            ${saved.length ? `<table class="bench-table"><thead><tr><th>${tr('Nom', 'Name')}</th><th>${tr('Appareil', 'Vehicle')}</th><th>${tr('kp / kd / f₀ / ζ_d / vent', 'kp / kd / f₀ / ζ_d / wind')}</th><th>${tr('Décollage', 'Liftoff')}</th><th>${tr('Retour', 'Return')}</th></tr></thead><tbody>${saved.map((r) => `<tr><td>${esc(r.name)}${r.opts ? `<br><small>${esc(r.opts)}</small>` : ''}</td><td>${r.veh === 'micro' ? 'micro' : 'Falcon 9'}</td><td>${r.gains.kp} / ${r.gains.kd} / ${r.gains.notchF0Hz} / ${r.gains.notchZetaDen} / ${r.gains.windMS} m/s</td><td>${r.asc ? `${okLabel(r.asc.ok)} · ${r.asc.alt.toFixed(1)} km · α ${r.asc.maxAlpha.toFixed(1)}° · β ${r.asc.maxBeta.toFixed(2)}° · ${tr('marges', 'margins')} ${esc(r.asc.marginsOk)}` : '—'}</td><td>${r.ret ? `${esc(r.ret.outcome)} · ${r.ret.v.toFixed(2)} m/s · ${r.ret.vlat.toFixed(2)} m/s ${tr('lat.', 'lat.')} · ${r.ret.x.toFixed(1)} m` : '—'}</td></tr>`).join('')}</tbody></table>` : `<p style="font-size:.8rem;color:var(--muted)">${tr("Lancez un décollage ou un retour puis gardez le réglage pour le comparer à d'autres.", 'Run a liftoff or a return, then keep the tuning to compare it with others.')}</p>`}
          </div>
          <div class="bench-card"><h3>${tr('Hypothèses utilisées par cet appareil', 'Assumptions used by this vehicle')} (${hyp.length})</h3>
            <p style="font-size:.78rem;color:var(--muted)">${tr("Les valeurs ci-dessous n'ont pas de source constructeur : les résultats sont cohérents et démontrables, pas validés contre un vol réel.", 'The values below have no manufacturer source: the results are consistent and demonstrable, not validated against a real flight.')}</p>
            <table class="bench-table bench-hyp"><thead><tr><th>${tr('Hypothèse', 'Assumption')}</th><th>${tr('Valeur', 'Value')}</th><th>${tr('Plage / limite mesurée', 'Range / measured limit')}</th><th>${tr('Effet mesuré', 'Measured effect')}</th><th>${tr('Fiche', 'Sheet')}</th></tr></thead><tbody>${hyp.map((h) => `<tr><td>${esc(h.description)}</td><td>${esc(h.valeur)}</td><td>${esc(h.plage)}</td><td>${esc(h.effetMesure)}</td><td>${esc(h.fiche)}</td></tr>`).join('')}</tbody></table></div>
        </div>
      </div>`;
    persistState();
    stopAnimation();
    const animHost = root.querySelector<HTMLElement>('#bench-anim');
    if (animHost && lastReturn) mountReturnAnimation(animHost, lastReturn.r, lastReturn.lengthM);
    const railEl = root.querySelector<HTMLElement>('#exp-rail');
    if (railEl) {
      railCtl = enhanceRail(railEl);
      const c = railEl.querySelector<HTMLElement>(`:scope > .rail-card[data-card="${activeExp}"]`);
      if (c && railEl.clientWidth > 0) railEl.scrollLeft = c.offsetLeft - (railEl.clientWidth - c.offsetWidth) / 2;
      railCtl.refresh();
    }
    root.querySelectorAll<HTMLButtonElement>('button[data-expmode]').forEach((b) => {
      b.onclick = () => { expMode = b.dataset['expmode'] === 'list' ? 'list' : 'cards'; try { localStorage.setItem('fusee-banc-parcours', expMode); } catch { /* stockage indisponible */ } render(); };
    });
    root.querySelectorAll<HTMLButtonElement>('button[data-exp]').forEach((b) => {
      b.onclick = () => {
        activeExp = Number(b.dataset['exp']); const e = EXPERIENCES[activeExp]!;
        veh = e.veh; const su = experienceSetup(e); gains = su.gains; land = su.land;
        groundGuid = Boolean(e.guidageSol); useSensor = Boolean(e.sensor); if (e.sensor) sensor = { ...e.sensor }; useFail = Boolean(e.panne); useServo = Boolean(e.servoHz); if (e.servoHz) servoHz = e.servoHz;
        state.asc = ''; state.ret = ''; render();
        (root.querySelector(e.lancer === 'decollage' ? '#bench-asc' : '#bench-ret') as HTMLButtonElement).click();
        window.setTimeout(() => (root.querySelector(e.lancer === 'decollage' ? '#bench-asc-out' : '#bench-ret-out') as HTMLElement).scrollIntoView({ behavior: 'smooth', block: 'start' }), 600);
      };
    });
    (root.querySelector('#bench-veh') as HTMLSelectElement).onchange = (e) => { veh = (e.target as HTMLSelectElement).value as BenchVehicleId; gains = defaultGains(veh); land = defaultLanding(veh); state.asc = ''; state.ret = ''; state.rob = ''; render(); };
    (root.querySelector('#bench-link') as HTMLButtonElement).onclick = () => {
      const url = `${window.location.origin}${window.location.pathname}#r=${encodeBenchSetting({ veh, gains, land, options: options() })}`;
      window.location.hash = `r=${url.split('#r=')[1]}`;
      void navigator.clipboard?.writeText(url).then(() => { badge.textContent = tr('lien copié', 'link copied'); }, () => { badge.textContent = tr("lien dans la barre d'adresse", 'link in the address bar'); });
    };
    (root.querySelector('#bench-reset') as HTMLButtonElement).onclick = () => { gains = defaultGains(veh); land = defaultLanding(veh); render(); };
    root.querySelectorAll<HTMLInputElement>('input[data-g]').forEach((i) => { i.onchange = () => { (gains as unknown as Record<string, number>)[i.dataset['g']!] = Number(i.value); persistState(); }; });
    root.querySelectorAll<HTMLInputElement>('input[data-l]').forEach((i) => { i.onchange = () => { (land as unknown as Record<string, number>)[i.dataset['l']!] = Number(i.value); persistState(); }; });
    (root.querySelector('#opt-sensor') as HTMLInputElement).onchange = (e) => { useSensor = (e.target as HTMLInputElement).checked; render(); };
    (root.querySelector('#opt-fail') as HTMLInputElement).onchange = (e) => { useFail = (e.target as HTMLInputElement).checked; render(); };
    (root.querySelector('#opt-ground') as HTMLInputElement).onchange = (e) => { groundGuid = (e.target as HTMLInputElement).checked; render(); };
    (root.querySelector('#opt-servo') as HTMLInputElement).onchange = (e) => { useServo = (e.target as HTMLInputElement).checked; render(); };
    root.querySelectorAll<HTMLInputElement>('input[data-s]').forEach((i) => { i.onchange = () => { (sensor as unknown as Record<string, number>)[i.dataset['s']!] = Number(i.value); persistState(); }; });
    root.querySelectorAll<HTMLInputElement>('input[data-f]').forEach((i) => { i.onchange = () => { (fail as unknown as Record<string, number>)[i.dataset['f']!] = Number(i.value); persistState(); }; });
    root.querySelectorAll<HTMLInputElement>('input[data-h]').forEach((i) => { i.onchange = () => { servoHz = Number(i.value); persistState(); }; });
    (root.querySelector('#bench-save') as HTMLButtonElement).onclick = () => { saved.push({ name: tr(`Réglage ${saved.length + 1}`, `Setting ${saved.length + 1}`), opts: [useSensor ? tr(`capteur ${sensor.delayMs} ms`, `sensor ${sensor.delayMs} ms`) : '', useFail && veh === 'falcon9' ? tr('panne moteur', 'engine failure') : '', useServo ? `servo ${servoHz} Hz` : ''].filter(Boolean).join(', '), veh, gains: { ...gains }, land: { ...land }, asc: last.asc, ret: last.ret }); persist(); render(); };
    (root.querySelector('#bench-export') as HTMLButtonElement).onclick = () => download('reglages-banc-fusee.json', JSON.stringify({ schema: 'banc-reglages/1', reglages: saved }, null, 2), 'application/json');
    (root.querySelector('#bench-import') as HTMLButtonElement).onclick = () => (root.querySelector('#bench-file') as HTMLInputElement).click();
    (root.querySelector('#bench-file') as HTMLInputElement).onchange = (e) => {
      const f = (e.target as HTMLInputElement).files?.[0]; if (!f) return;
      void f.text().then((t) => { try { const j = JSON.parse(t) as { schema?: string; reglages?: Saved[] }; if (j.schema === 'banc-reglages/1' && Array.isArray(j.reglages)) { saved = saved.concat(j.reglages.filter((r) => r && (r.veh === 'micro' || r.veh === 'falcon9') && r.gains && r.land)); persist(); render(); } else badge.textContent = tr('fichier non reconnu', 'file not recognised'); } catch { badge.textContent = tr('fichier illisible', 'unreadable file'); } });
    };
    (root.querySelector('#bench-csv') as HTMLButtonElement).onclick = () => { if (!lastSeries) { badge.textContent = tr('aucun calcul à exporter', 'no computation to export'); return; } download(`${lastSeries.name}.csv`, [lastSeries.header.join(';'), ...lastSeries.rows.map((r) => r.join(';'))].join('\n'), 'text/csv'); };
    (root.querySelector('#bench-compare') as HTMLButtonElement).onclick = () => {
      const out = root.querySelector('#bench-compare-out') as HTMLElement;
      const sets = [{ name: tr('courant', 'current'), g: gains }, ...saved.filter((r) => r.veh === veh).slice(-4).map((r) => ({ name: r.name, g: r.gains }))];
      if (sets.length < 2) { out.innerHTML = `<i>${tr("Gardez d'abord au moins un réglage de cet appareil.", 'First keep at least one tuning for this vehicle.')}</i>`; return; }
      badge.textContent = tr('superposition…', 'overlaying…');
      setTimeout(() => {
        const palette = ['#38bdf8', '#fbbf24', '#34d399', '#c084fc', '#f87171'];
        const runs = sets.map((x) => ({ name: x.name, r: runAscentBench(DATA[veh], x.g, 100, options()) }));
        const t = runs[0]!.r.t;
        out.innerHTML = `<div class="bench-charts">${chart(tr('Altitude [km] (superposition)', 'Altitude [km] (overlay)'), t, runs.map((x, i) => ({ name: x.name, y: x.r.altKm, color: palette[i % 5]! })), 't [s]')}${chart(tr('Incidence [°] (superposition)', 'Angle of attack [°] (overlay)'), t, runs.map((x, i) => ({ name: x.name, y: x.r.alphaDeg, color: palette[i % 5]! })), 't [s]')}${chart(tr('Braquage [°] (superposition)', 'Gimbal deflection [°] (overlay)'), t, runs.map((x, i) => ({ name: x.name, y: x.r.betaDeg, color: palette[i % 5]! })), 't [s]')}</div><p style="font-size:.75rem;color:var(--muted)">${runs.map((x, i) => `<span style="color:${palette[i % 5]}">■</span> ${esc(x.name)} : ${okLabel(x.r.ok)}, ${x.r.kpis.altKm.toFixed(1)} km, α ${x.r.kpis.maxAlphaDeg.toFixed(1)}°`).join(' · ')}. ${tr("Les options actuellement cochées s'appliquent à tous.", 'The options currently checked apply to all.')}</p>`;
        badge.textContent = tr('superposition tracée', 'overlay plotted');
      }, 20);
    };
    (root.querySelector('#bench-clear') as HTMLButtonElement).onclick = () => { saved = []; persist(); render(); };
    (root.querySelector('#bench-asc') as HTMLButtonElement).onclick = () => {
      badge.textContent = tr('calcul du décollage…', 'computing the liftoff…');
      setTimeout(() => {
        const r = runAscentBench(DATA[veh], gains, 100, options());
        const k = r.kpis;
        lastSeries = { name: `decollage-${veh}`, header: [tr('t_s', 't_s'), tr('altitude_km', 'altitude_km'), tr('incidence_deg', 'angle_of_attack_deg'), tr('braquage_deg', 'gimbal_deg'), 'q_kPa'], rows: r.t.map((t, i) => [t, r.altKm[i]!, r.alphaDeg[i]!, r.betaDeg[i]!, r.qKpa[i]!]) };
        last.asc = { ok: r.ok, alt: k.altKm, maxQ: k.maxQKpa, maxAlpha: k.maxAlphaDeg, maxBeta: k.maxBetaDeg, marginsOk: r.margins ? `${r.margins.filter((m) => m.compliant).length}/${r.margins.length}` : tr('n/d', 'n/a') };
        const margins = r.margins ? `<h4>${tr("Marges aux points de vol (programmation par l'autorité)", 'Margins at flight points (gain scheduling by authority)')}</h4><table class="bench-table"><thead><tr><th>${tr('Point', 'Point')}</th><th>Source</th><th>${tr('Gain bas', 'Low gain')}</th><th>${tr('Gain haut', 'High gain')}</th><th>${tr('Phase', 'Phase')}</th><th>${tr('Retard', 'Delay')}</th><th title="${tr("Alerte informative : la courbe de Nichols pénètre le gabarit ±6 dB / ±30° (n'entre pas dans les critères)", 'Informational warning: the Nichols curve enters the ±6 dB / ±30° template (not part of the criteria)')}">Nichols</th><th></th></tr></thead><tbody>${r.margins.map((m) => `<tr><td>${esc(flightPointLabel(m.point.name))}</td><td>${esc(flightPointSourceLabel(m.point.source))}</td><td>${Number.isFinite(m.margins.lfgmDb) ? m.margins.lfgmDb.toFixed(1) : '∞'} dB</td><td>${m.margins.hfgmDb.toFixed(1)} dB</td><td>${m.margins.phaseMarginDeg.toFixed(1)}°</td><td>${m.margins.delayMarginMs.toFixed(0)} ms</td><td>${m.nichols.hit ? `<span class="badge warn" title="${tr(`profondeur ${m.nichols.depth.toFixed(2)} à ${m.nichols.freqHz.toFixed(2)} Hz`, `depth ${m.nichols.depth.toFixed(2)} at ${m.nichols.freqHz.toFixed(2)} Hz`)}">${tr('alerte', 'warning')}</span>` : '—'}</td><td><span class="badge ${m.compliant ? 'ok' : 'warn'}">${m.compliant ? tr('conforme', 'compliant') : tr('hors critère', 'out of criterion')}</span></td></tr>`).join('')}</tbody></table>` : `<p style="font-size:.8rem;color:var(--muted)">${tr('Marges en plusieurs points de vol : disponibles pour le micro-lanceur seulement.', 'Margins at several flight points: available for the micro-launcher only.')}</p>`;
        state.asc = `<div><span class="badge ${r.ok ? 'ok' : 'err'}">${r.ok ? tr('décollage conforme', 'compliant liftoff') : tr('décollage hors critères', 'liftoff out of criteria')}</span> ${tr(`altitude ${k.altKm.toFixed(1)} km · vitesse ${k.speedMS.toFixed(0)} m/s · q max ${k.maxQKpa.toFixed(1)} kPa · masse ${k.massKg.toFixed(0)} kg`, `altitude ${k.altKm.toFixed(1)} km · speed ${k.speedMS.toFixed(0)} m/s · max q ${k.maxQKpa.toFixed(1)} kPa · mass ${k.massKg.toFixed(0)} kg`)}</div>${criteriaTable(r.criteria)}<div class="bench-charts">${chart(tr('Altitude [km]', 'Altitude [km]'), r.t, [{ name: tr('altitude', 'altitude'), y: r.altKm, color: '#38bdf8' }], 't [s]')}${chart(tr('Incidence [°] et braquage [°]', 'Angle of attack [°] and gimbal deflection [°]'), r.t, [{ name: tr('incidence', 'angle of attack'), y: r.alphaDeg, color: '#fbbf24' }, { name: tr('braquage', 'gimbal'), y: r.betaDeg, color: '#34d399' }], 't [s]')}${chart(tr('Pression dynamique [kPa]', 'Dynamic pressure [kPa]'), r.t, [{ name: 'q', y: r.qKpa, color: '#c084fc' }], 't [s]')}</div>${margins}`;
        badge.textContent = r.ok ? tr('décollage conforme', 'compliant liftoff') : tr('décollage hors critères', 'liftoff out of criteria');
        (root.querySelector('#bench-asc-out') as HTMLElement).innerHTML = state.asc;
      }, 20);
    };
    const robTable = (title: string, r: RobustnessReport): string => `<div><b>${esc(title)}</b> : <span class="badge ${r.nOk === r.n ? 'ok' : r.nOk >= r.n * 0.7 ? 'warn' : 'err'}">${tr(`${r.nOk} cas conformes sur ${r.n}`, `${r.nOk} of ${r.n} cases compliant`)}</span></div><table class="bench-table"><thead><tr><th>${tr('Cas', 'Case')}</th><th>${tr('Résultat', 'Result')}</th><th></th></tr></thead><tbody>${r.cases.map((c) => `<tr><td>${esc(c.label)}</td><td>${esc(c.detail)}</td><td><span class="badge ${c.ok ? 'ok' : 'err'}">${c.ok ? 'ok' : tr('hors critère', 'out of criterion')}</span></td></tr>`).join('')}</tbody></table>`;
    const bindMap = (): void => { root.querySelectorAll<HTMLTableCellElement>('#bench-map-table td[data-kp]').forEach((td) => { td.onclick = () => { gains = { ...gains, kp: Number(td.dataset['kp']), kd: Number(td.dataset['kd']) }; render(); }; }); };
    bindMap();
    (root.querySelector('#bench-map') as HTMLButtonElement).onclick = () => {
      badge.textContent = tr('carte en calcul…', 'computing the map…'); const out = root.querySelector('#bench-map-out') as HTMLElement; out.innerHTML = '<progress id="map-prog" max="1" value="0" style="width:100%"></progress>';
      void inWorker<GainMap>({ task: 'gainMap', veh, gains: { ...gains }, kpMult: [...GAIN_MAP_MULTIPLIERS], kdMult: [...GAIN_MAP_MULTIPLIERS] }, (p) => { const el = root.querySelector('#map-prog') as HTMLProgressElement | null; if (el) el.value = p; }).then((m) => { gainMap = m; mapVeh = veh; badge.textContent = tr(`carte : ${m.nConforme} conformes`, `map: ${m.nConforme} compliant`); out.innerHTML = mapHtml(); bindMap(); }, (err) => { out.innerHTML = `<i>${tr('erreur', 'error')} : ${esc(String(err))}</i>`; });
    };
    const bindLMap = (): void => { root.querySelectorAll<HTMLTableCellElement>('#bench-lmap-table td[data-tilt]').forEach((td) => { td.onclick = () => { land = { ...land, maxTiltDeg: Number(td.dataset['tilt']), lateralLeadS: Number(td.dataset['lead']) }; render(); }; }); };
    bindLMap();
    root.querySelectorAll<HTMLButtonElement>('button[data-ch]').forEach((b) => {
      b.onclick = () => {
        const c = CHALLENGES.find((x) => x.id === b.dataset['ch'])!;
        if (c.veh !== veh) { challengeMsg[c.id] = tr(`Ce défi se joue avec ${c.veh === 'micro' ? 'le micro-lanceur' : 'le Falcon 9'} : changez d'appareil (ou appliquez la solution connue).`, `This challenge is played with the ${c.veh === 'micro' ? 'micro-launcher' : 'Falcon 9'}: change vehicle (or apply the known solution).`); render(); return; }
        badge.textContent = tr('défi en calcul…', 'computing the challenge…'); challengeMsg[c.id] = tr('calcul en cours…', 'computing…'); (b.parentElement!.querySelector('div') as HTMLElement).textContent = tr('calcul en cours…', 'computing…');
        void inWorker<{ ok: boolean; detail: string }>({ task: 'challenge', veh, challengeId: c.id, gains: { ...gains }, land: { ...land } }).then((r) => {
          challengeMsg[c.id] = `${r.ok ? tr('✔ Réussi', '✔ Passed') : tr('✘ Pas encore', '✘ Not yet')} — ${r.detail}`; if (r.ok) { wins[c.id] = true; try { localStorage.setItem('fusee-banc-defis', JSON.stringify(wins)); } catch { /* stockage indisponible */ } }
          badge.textContent = r.ok ? tr('défi réussi', 'challenge passed') : tr('défi non réussi', 'challenge not passed'); render();
          (root.querySelector(`button[data-ch="${c.id}"]`)?.closest('details') as HTMLDetailsElement | null)?.setAttribute('open', '');
        }, (err) => { challengeMsg[c.id] = `${tr('erreur', 'error')} : ${String(err)}`; badge.textContent = tr('erreur de calcul', 'computation error'); render(); });
      };
    });
    root.querySelectorAll<HTMLButtonElement>('button[data-sol]').forEach((b) => {
      b.onclick = () => { const c = CHALLENGES.find((x) => x.id === b.dataset['sol'])!; const sol = solutionSetting(c)!; veh = c.veh; gains = sol.gains; land = sol.land; challengeMsg[c.id] = tr('Solution appliquée : lancez « Tester mon réglage ».', 'Solution applied: run “Test my tuning”.'); render(); (root.querySelector(`button[data-ch="${c.id}"]`)?.closest('details') as HTMLDetailsElement | null)?.setAttribute('open', ''); };
    });
    (root.querySelector('#bench-sens') as HTMLButtonElement).onclick = () => {
      badge.textContent = tr('classement en calcul…', 'computing the ranking…'); const out = root.querySelector('#bench-sens-out') as HTMLElement; out.innerHTML = '<progress style="width:100%"></progress>';
      void inWorker<SensitivityRow[]>({ task: 'sensitivity', veh }).then((r) => { sens = r; sensVeh = veh; badge.textContent = tr(`plus sensible : ${r[0]!.label}`, `most sensitive: ${r[0]!.label}`); out.innerHTML = sensHtml(); }, (err) => { out.innerHTML = `<i>${tr('erreur', 'error')} : ${esc(String(err))}</i>`; });
    };
    (root.querySelector('#bench-lmap') as HTMLButtonElement).onclick = () => {
      badge.textContent = tr('carte du retour en calcul…', 'computing the return map…'); const out = root.querySelector('#bench-lmap-out') as HTMLElement; out.innerHTML = '<progress style="width:100%"></progress>';
      void inWorker<LandingMap>({ task: 'landingMap', veh, land: { ...land } }).then((m) => { landMap = m; landMapVeh = veh; badge.textContent = tr(`carte du retour : ${m.nAll} cases 3/3`, `return map: ${m.nAll} cells 3/3`); out.innerHTML = landMapHtml(); bindLMap(); }, (err) => { out.innerHTML = `<i>${tr('erreur', 'error')} : ${esc(String(err))}</i>`; });
    };
    const robFailed = (err: unknown): void => { badge.textContent = tr('erreur de calcul', 'computation error'); const o = root.querySelector('#bench-rob-out'); if (o) o.innerHTML = `<i>${tr('erreur', 'error')} : ${esc(String(err))}</i>`; };
    const showRob = (title: string, r: RobustnessReport): void => { state.rob = robTable(title, r); badge.textContent = tr('robustesse calculée', 'robustness computed'); const o = root.querySelector('#bench-rob-out') as HTMLElement; o.innerHTML = state.rob; o.scrollIntoView({ behavior: 'smooth', block: 'start' }); };
    (root.querySelector('#bench-rob-asc') as HTMLButtonElement).onclick = () => { badge.textContent = tr('robustesse du décollage…', 'computing liftoff robustness…'); (root.querySelector('#bench-rob-out') as HTMLElement).innerHTML = '<progress style="width:100%"></progress>'; void inWorker<RobustnessReport>({ task: 'robAscent', veh, gains: { ...gains } }).then((r) => showRob(tr('Décollage', 'Liftoff'), r), robFailed); };
    (root.querySelector('#bench-rob-ret') as HTMLButtonElement).onclick = () => { badge.textContent = tr('robustesse du retour…', 'computing return robustness…'); (root.querySelector('#bench-rob-out') as HTMLElement).innerHTML = '<progress style="width:100%"></progress>'; void inWorker<RobustnessReport>({ task: 'robReturn', veh, land: { ...land } }).then((r) => showRob(tr('Retour', 'Return'), r), robFailed); };
    (root.querySelector('#bench-ret') as HTMLButtonElement).onclick = () => {
      badge.textContent = tr('calcul du retour…', 'computing the return…');
      setTimeout(() => {
        const r = runReturnBench(DATA[veh], land);
        lastSeries = { name: `retour-${veh}`, header: ['t_s', 'altitude_km', tr('vitesse_verticale_m_s', 'vertical_speed_m_s'), tr('ecart_cible_m', 'target_offset_m'), tr('inclinaison_rad', 'tilt_rad'), tr('manette', 'throttle')], rows: r.t.map((t, i) => [t, r.zKm[i]!, r.vzMS[i]!, r.xM[i]!, r.thetaRad[i]!, r.throttle[i]!]) };
        last.ret = { ok: r.ok, outcome: r.result.outcome, v: r.result.vContactMS, vlat: r.result.vxContactMS, x: r.result.xContactM };
        state.ret = `<div><span class="badge ${r.ok ? 'ok' : 'err'}">${r.ok ? tr('pose conforme', 'compliant landing') : tr('pose hors critères', 'landing out of criteria')}</span> ${tr('issue', 'outcome')} : ${esc(r.result.outcome)} · ${tr(`ergols utilisés ${r.result.propellantUsedKg.toFixed(0)} kg · allumage à ${r.result.ignitionAltM?.toFixed(0) ?? '—'} m`, `propellant used ${r.result.propellantUsedKg.toFixed(0)} kg · ignition at ${r.result.ignitionAltM?.toFixed(0) ?? '—'} m`)}</div>${criteriaTable(r.criteria)}<div id="bench-anim" style="margin-top:8px"></div><div class="bench-charts">${chart('Altitude [km]', r.t, [{ name: tr('altitude', 'altitude'), y: r.zKm, color: '#38bdf8' }], 't [s]')}${chart(tr('Vitesse verticale [m/s]', 'Vertical speed [m/s]'), r.t, [{ name: tr('vitesse verticale', 'vertical speed'), y: r.vzMS, color: '#fbbf24' }], 't [s]')}${chart(tr('Écart à la cible [m]', 'Offset from target [m]'), r.t, [{ name: 'x', y: r.xM, color: '#34d399' }], 't [s]')}</div>`;
        badge.textContent = r.ok ? tr('pose conforme', 'compliant landing') : tr('pose hors critères', 'landing out of criteria');
        (root.querySelector('#bench-ret-out') as HTMLElement).innerHTML = state.ret;
        lastReturn = { r, lengthM: DATA[veh].returnSpec.stageLengthM };
        mountReturnAnimation(root.querySelector('#bench-anim') as HTMLElement, r, lastReturn.lengthM);
      }, 20);
    };
  };
  let restored: ReturnType<typeof decodeBenchSetting> = null;
  try { const t = localStorage.getItem('fusee-banc-etat'); if (t && !window.location.hash.startsWith('#r=')) restored = decodeBenchSetting(t); } catch { restored = null; }
  const hash = window.location.hash.startsWith('#r=') ? decodeBenchSetting(window.location.hash.slice(3)) : restored;
  if (hash) { groundGuid = hash.options.groundGuidance === true; veh = hash.veh; gains = hash.gains; land = hash.land; useSensor = Boolean(hash.options.sensor); if (hash.options.sensor) sensor = { ...hash.options.sensor }; useFail = Boolean(hash.options.engineFailure); if (hash.options.engineFailure) fail = { ...hash.options.engineFailure }; useServo = Boolean(hash.options.servoBandwidthHz); if (hash.options.servoBandwidthHz) servoHz = hash.options.servoBandwidthHz; }
  render();
}
