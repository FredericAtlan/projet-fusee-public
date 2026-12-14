/**
 * Banc de réglage : un jeu de gains, deux appareils, décollage et retour (fiche 87). Toute la physique vient de @projetfusee/analysis (tuning_bench.ts) ;
 * ce module ne fait que des champs, des boutons, un tableau de critères et des courbes SVG.
 */
import { CHALLENGES, EXPERIENCES, HYPOTHESES, solutionSetting, experienceSetup, defaultGains, defaultLanding, hypothesesFor, runAscentBench, decodeBenchSetting, encodeBenchSetting, GAIN_MAP_MULTIPLIERS, LANDING_MAP_MULTIPLIERS, runReturnBench, type BenchCriterion, type GainMap, type LandingMap, type SensitivityRow, type RobustnessReport, type BenchGains, type BenchLandingParams, type BenchOptions, type BenchVehicleId } from '@projetfusee/analysis';
import { BENCH_DATA } from './bench_data.js';
import type { BenchTask } from './bench_worker.js';

void HYPOTHESES;
const DATA = BENCH_DATA;

const GAIN_FIELDS: Array<{ key: keyof BenchGains; label: string; step: number; unit: string }> = [
  { key: 'kp', label: 'kp (gain de position)', step: 0.05, unit: '' },
  { key: 'kd', label: 'kd (gain de vitesse)', step: 0.05, unit: '' },
  { key: 'ki', label: 'ki (intégrale)', step: 0.01, unit: '' },
  { key: 'notchF0Hz', label: 'coupe-bande f₀', step: 0.05, unit: 'Hz' },
  { key: 'notchZetaDen', label: 'coupe-bande ζ_d', step: 0.05, unit: '' },
  { key: 'windMS', label: 'vent moyen de surface (arrière)', step: 1, unit: 'm/s' },
];
const LAND_FIELDS: Array<{ key: keyof BenchLandingParams; label: string; step: number; unit: string }> = [
  { key: 'corridorFrac', label: 'corridor d\'allumage', step: 0.05, unit: '' },
  { key: 'gateAltM', label: 'porte terminale', step: 5, unit: 'm' },
  { key: 'maxTiltDeg', label: 'inclinaison maximale', step: 2, unit: '°' },
  { key: 'lateralLeadS', label: 'anticipation latérale', step: 0.2, unit: 's' },
  { key: 'windHorizontalMS', label: 'vent horizontal', step: 1, unit: 'm/s' },
];


let worker: Worker | null = null;
let nextId = 1;
type DistributiveOmit<T, K extends keyof T> = T extends unknown ? Omit<T, K> : never;
/** Lance une tâche lourde dans le Web Worker (l'interface reste fluide) avec progression éventuelle. */
function inWorker<T>(task: DistributiveOmit<BenchTask, 'id'>, onProgress?: (p: number) => void): Promise<T> {
  if (!worker) worker = new Worker(new URL('./bench_worker.ts', import.meta.url), { type: 'module' });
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

const esc = (s: string) => s.replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c]!);

function chart(title: string, x: number[], series: Array<{ name: string; y: number[]; color: string }>, xLabel: string): string {
  const W = 420; const H = 170; const m = { l: 44, r: 8, t: 22, b: 24 };
  if (x.length < 2) return `<div class="bench-chart"><b>${esc(title)}</b><div>pas de données</div></div>`;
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
  return `<table class="bench-table"><thead><tr><th>Critère</th><th>Mesure</th><th>Limite</th><th></th></tr></thead><tbody>${cs.map((c) => `<tr><td>${esc(c.label)}</td><td>${esc(c.value)}</td><td>${esc(c.limit)}</td><td><span class="badge ${c.ok ? 'ok' : 'err'}">${c.ok ? 'ok' : 'hors critère'}</span></td></tr>`).join('')}</tbody></table>`;
}


/** Animation 2D du retour : trajectoire (écart à la cible, altitude) et fusée orientée avec sa flamme ; curseur de temps. */
function mountReturnAnimation(host: HTMLElement, r: ReturnType<typeof runReturnBench>, stageLengthM: number): void {
  const W = 420; const H = 300;
  host.innerHTML = `<canvas width="${W}" height="${H}" style="width:100%;max-width:${W}px;background:#0b101b;border:1px solid #2b3a55;border-radius:8px"></canvas><div style="display:flex;gap:8px;align-items:center;margin-top:4px"><button class="bench-btn" id="anim-play">▶ Rejouer</button><input type="range" id="anim-t" min="0" max="${Math.max(r.t.length - 1, 1)}" value="0" style="flex:1"/><span id="anim-lab" style="font-size:.75rem;color:var(--muted)"></span></div>`;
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
    lab.textContent = `t = ${r.t[k]!.toFixed(1)} s · altitude ${zs[k]!.toFixed(0)} m · écart ${xs[k]!.toFixed(0)} m`;
  };
  let timer: number | null = null;
  slider.oninput = () => draw(Number(slider.value));
  (host.querySelector('#anim-play') as HTMLButtonElement).onclick = () => { if (timer !== null) window.clearInterval(timer); let i = 0; timer = window.setInterval(() => { slider.value = String(i); draw(i); i += Math.max(1, Math.floor(r.t.length / 160)); if (i >= r.t.length) { window.clearInterval(timer!); timer = null; draw(r.t.length - 1); } }, 40); };
  draw(r.t.length - 1); slider.value = String(r.t.length - 1);
}

export function mountTuningBench(root: HTMLElement, badge: HTMLElement): void {
  let veh: BenchVehicleId = 'micro';
  let gains: BenchGains = defaultGains(veh);
  let land: BenchLandingParams = defaultLanding(veh);
  const state: { asc: string; ret: string; rob: string } = { asc: '', ret: '', rob: '' };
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
  let lastSeries: { name: string; header: string[]; rows: number[][] } | null = null;
  const download = (name: string, text: string, mime: string): void => { const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([text], { type: mime })); a.download = name; a.click(); URL.revokeObjectURL(a.href); };
  const options = (): BenchOptions => ({ sensor: useSensor ? sensor : null, engineFailure: useFail && veh === 'falcon9' ? fail : null, servoBandwidthHz: useServo ? servoHz : null, groundGuidance: groundGuid });

  const mapHtml = (): string => {
    if (!gainMap || mapVeh !== veh) return `<p style="font-size:.8rem;color:var(--muted)">${esc(mapProgress)}La carte rejoue le décollage (80 s) pour 49 couples (kp × a, kd × b) et colore chaque case : <b style="color:#34d399">conforme</b>, <b style="color:#fbbf24">fragile</b> (vole mais un critère, souvent les marges, est hors limites), <b style="color:#f87171">bascule</b>. Cliquez une case pour appliquer ses gains.</p>`;
    const col = { conforme: '#34d399', fragile: '#fbbf24', bascule: '#f87171' } as const;
    const head = `<tr><th>kd ↓ / kp →</th>${gainMap.kpMult.map((a) => `<th>×${a}</th>`).join('')}</tr>`;
    const body = gainMap.cells.map((row, i) => `<tr><th>×${gainMap!.kdMult[i]}</th>${row.map((c) => `<td data-kp="${c.kp}" data-kd="${c.kd}" title="kp ${c.kp.toFixed(2)} · kd ${c.kd.toFixed(2)} · α ${c.alphaDeg.toFixed(1)}° · ${c.altKm.toFixed(1)} km · marges ${c.marginsOk}" style="background:${col[c.state]};cursor:pointer;text-align:center;min-width:34px;color:#06101e;font-weight:700">${c.state === 'conforme' ? '✓' : c.state === 'fragile' ? '~' : '✕'}</td>`).join('')}</tr>`).join('');
    return `<div><span class="badge ok">${gainMap.nConforme} conformes</span> <span class="badge warn">${gainMap.nFragile} fragiles</span> <span class="badge err">${gainMap.nBascule} basculent</span></div><table class="bench-table" id="bench-map-table">${head}${body}</table>`;
  };
  const challengesHtml = (): string => `<p style="font-size:.78rem;color:var(--muted)">Chaque défi fixe une condition dure. Réglez les gains ou la loi d'atterrissage, puis « Tester mon réglage ». Les défis <b>ouverts</b> n'ont aucune solution connue : à vous de les battre. ${Object.values(wins).filter(Boolean).length}/${CHALLENGES.length} réussis.</p>${CHALLENGES.map((c) => `<details class="bench-exp"><summary><b>${esc(c.titre)}</b> <small>(${c.veh === 'micro' ? 'micro-lanceur' : 'Falcon 9'}, ${c.kind}${c.ouvert ? ', ouvert' : ''})</small> ${wins[c.id] ? '<span class="badge ok">réussi</span>' : ''}</summary><p style="font-size:.8rem">${esc(c.enonce)}</p><p style="font-size:.78rem;color:var(--muted)"><b>Indice :</b> ${esc(c.indice)}</p><button class="bench-btn" data-ch="${c.id}">▶ Tester mon réglage</button>${c.solution ? `<button class="bench-btn" data-sol="${c.id}">💡 Appliquer la solution connue</button>` : ''}<div style="font-size:.8rem;margin-top:4px">${esc(challengeMsg[c.id] ?? '')}</div></details>`).join('')}`;
  const sensHtml = (): string => {
    if (!sens || sensVeh !== veh) return '<p style="font-size:.8rem;color:var(--muted)">Rejoue le réglage par défaut avec deux valeurs de chaque hypothèse sans source (une basse, une haute) et classe les hypothèses par effet mesuré : celles du haut sont à sourcer en priorité. 9 hypothèses, ≈ 6 s.</p>';
    const mx = Math.max(1, ...sens.map((r) => r.impact));
    return `<table class="bench-table"><thead><tr><th>Hypothèse</th><th>Valeur basse</th><th>Valeur haute</th><th>Effet</th></tr></thead><tbody>${sens.map((r) => `<tr><td>${esc(r.label)}<br><small>${r.kind === 'decollage' ? 'décollage' : 'retour'} · ${esc(r.keyLabel)}</small></td><td>${esc(r.lowLabel)} : <span class="badge ${r.lowOk ? 'ok' : 'err'}">${r.lowOk ? 'ok' : 'hors critère'}</span> ${r.lowKey.toFixed(2)}</td><td>${esc(r.highLabel)} : <span class="badge ${r.highOk ? 'ok' : 'err'}">${r.highOk ? 'ok' : 'hors critère'}</span> ${r.highKey.toFixed(2)}</td><td><div style="background:#22304a;border-radius:4px;width:140px"><div style="background:${r.flips ? '#f87171' : '#38bdf8'};height:10px;border-radius:4px;width:${Math.min(100, (100 * r.impact) / mx).toFixed(0)}%"></div></div><small>${r.impact.toFixed(2)}${r.flips ? ` · ${r.flips} verdict${r.flips > 1 ? 's' : ''} change${r.flips > 1 ? 'nt' : ''}` : ''}</small></td></tr>`).join('')}</tbody></table>`;
  };
  const landMapHtml = (): string => {
    if (!landMap || landMapVeh !== veh) return `<p style="font-size:.8rem;color:var(--muted)">La carte rejoue le retour (nominal, vent −2 et +2 m/s) pour 25 couples (inclinaison maximale × a, anticipation × b) : <b style="color:#34d399">3/3</b> posés, <b style="color:#fbbf24">1 à 2</b>, <b style="color:#f87171">0</b>. Cliquez une case pour appliquer ses paramètres.</p>`;
    const col = (n: number, t: number) => (n === t ? '#34d399' : n > 0 ? '#fbbf24' : '#f87171');
    const head = `<tr><th>anticipation ↓ / inclinaison →</th>${landMap.tiltMult.map((a) => `<th>×${a}</th>`).join('')}</tr>`;
    const body = landMap.cells.map((row, i) => `<tr><th>×${landMap!.leadMult[i]}</th>${row.map((c) => `<td data-tilt="${c.maxTiltDeg}" data-lead="${c.lateralLeadS}" title="inclinaison ${c.maxTiltDeg.toFixed(1)}° · anticipation ${c.lateralLeadS.toFixed(2)} s · ${c.nPose}/${c.nCases} posés · vitesse latérale nominale ${c.vLatNominalMS.toFixed(2)} m/s" style="background:${col(c.nPose, c.nCases)};cursor:pointer;text-align:center;min-width:34px;color:#06101e;font-weight:700">${c.nPose}/${c.nCases}</td>`).join('')}</tr>`).join('');
    return `<div><span class="badge ok">${landMap.nAll} cases 3/3</span> <span class="badge warn">${landMap.nSome} partielles</span> <span class="badge err">${landMap.nNone} échecs</span></div><table class="bench-table" id="bench-lmap-table">${head}${body}</table>`;
  };
  const render = (): void => {
    const hyp = hypothesesFor(veh);
    root.innerHTML = `
      <style>
        .bench-grid{display:grid;grid-template-columns:minmax(260px,320px) 1fr;gap:16px}
        .bench-card{background:rgba(20,30,48,.8);border:1px solid #2b3a55;border-radius:10px;padding:12px;margin-bottom:12px}
        .bench-card h3{margin:0 0 8px;color:var(--accent)}
        .bench-row{display:flex;justify-content:space-between;align-items:center;gap:8px;margin:5px 0;font-size:.85rem}
        .bench-row input[type=number]{width:84px}
        .bench-table{width:100%;border-collapse:collapse;font-size:.82rem}
        .bench-table td,.bench-table th{padding:4px 6px;border-bottom:1px solid #22304a;text-align:left}
        .bench-charts{display:grid;grid-template-columns:repeat(auto-fit,minmax(300px,1fr));gap:10px;margin-top:10px}
        .bench-chart b{font-size:.8rem}
        .bench-hyp td{font-size:.74rem;vertical-align:top}
        .bench-exp{border:1px solid #22304a;border-radius:8px;padding:6px 10px;margin:6px 0}
        .bench-exp summary{cursor:pointer}
        @media (max-width: 860px){.bench-grid{grid-template-columns:1fr}.bench-row input[type=number]{width:96px}.bench-table{display:block;overflow-x:auto}.bench-btn{margin-bottom:6px;white-space:normal}.bench-card{overflow-x:auto;max-width:100%}.bench-row label{flex:1;min-width:0}}
        .bench-btn{padding:8px 14px;border-radius:8px;border:1px solid var(--accent);background:transparent;color:var(--accent);cursor:pointer;margin-right:8px}
      </style>
      <div class="bench-grid">
        <div>
          <div class="bench-card"><h3>Appareil</h3>
            <select id="bench-veh"><option value="micro" ${veh === 'micro' ? 'selected' : ''}>Micro-lanceur (19 m, hypothèses de retour)</option><option value="falcon9" ${veh === 'falcon9' ? 'selected' : ''}>Falcon 9 Block 5</option></select>
            <div style="margin-top:8px"><button class="bench-btn" id="bench-reset">Valeurs par défaut</button><button class="bench-btn" id="bench-link">🔗 Copier le lien de ce réglage</button></div>
          </div>
          <div class="bench-card"><h3>Décollage : gains</h3>${GAIN_FIELDS.map((f) => `<div class="bench-row"><label>${f.label}${f.unit ? ` [${f.unit}]` : ''}</label><input type="number" step="${f.step}" data-g="${f.key}" value="${gains[f.key]}"/></div>`).join('')}
            <button class="bench-btn" id="bench-asc">▶ Lancer le décollage (100 s)</button><button class="bench-btn" id="bench-rob-asc">🧪 Robustesse</button></div>
          <div class="bench-card"><h3>Options (désactivées par défaut)</h3>
            <label class="bench-row"><span><input type="checkbox" id="opt-sensor" ${useSensor ? 'checked' : ''}/> capteur réaliste</span></label>
            ${useSensor ? `<div class="bench-row"><label>bruit gyro [rad/s]</label><input type="number" step="0.001" data-s="gyroNoiseRadS" value="${sensor.gyroNoiseRadS}"/></div><div class="bench-row"><label>bruit attitude [rad]</label><input type="number" step="0.0005" data-s="attNoiseRad" value="${sensor.attNoiseRad}"/></div><div class="bench-row"><label>retard [ms]</label><input type="number" step="10" data-s="delayMs" value="${sensor.delayMs}"/></div>` : ''}
            <label class="bench-row"><span><input type="checkbox" id="opt-fail" ${useFail ? 'checked' : ''} ${veh === 'falcon9' ? '' : 'disabled'}/> panne d'un moteur sur neuf (Falcon 9)</span></label>
            ${useFail && veh === 'falcon9' ? `<div class="bench-row"><label>à t = [s]</label><input type="number" step="5" data-f="tS" value="${fail.tS}"/></div>` : ''}
 <label class="bench-row"><span><input type="checkbox" id="opt-ground" ${groundGuid ? 'checked' : ''}/> guidage sur la vitesse SOL (ancien ; micro-lanceur)</span></label>
            <label class="bench-row"><span><input type="checkbox" id="opt-servo" ${useServo ? 'checked' : ''}/> servo de type hydraulique (hypothèse)</span></label>
            ${useServo ? `<div class="bench-row"><label>bande [Hz]</label><input type="number" step="0.5" data-h="servo" value="${servoHz}"/></div>` : ''}
          </div>
          <div class="bench-card"><h3>Retour : loi d'atterrissage</h3>${LAND_FIELDS.map((f) => `<div class="bench-row"><label>${f.label}${f.unit ? ` [${f.unit}]` : ''}</label><input type="number" step="${f.step}" data-l="${f.key}" value="${land[f.key]}"/></div>`).join('')}
            <button class="bench-btn" id="bench-ret">▶ Lancer le retour</button><button class="bench-btn" id="bench-rob-ret">🧪 Robustesse</button></div>
        </div>
        <div>
          <div class="bench-card"><h3>Parcours pédagogique : 9 expériences</h3>
            <p style="font-size:.78rem;color:var(--muted)">Chaque bouton règle le banc, lance le calcul et dit quoi regarder. Les valeurs reviennent aux défauts avec « Valeurs par défaut ».</p>
            ${EXPERIENCES.map((e, i) => `<details class="bench-exp"><summary><b>${esc(e.titre)}</b> <small>(${e.veh === 'micro' ? 'micro-lanceur' : 'Falcon 9'}, ${e.lancer})</small></summary><p style="font-size:.8rem"><b>Pourquoi :</b> ${esc(e.pourquoi)}</p><p style="font-size:.8rem"><b>À regarder :</b> ${esc(e.regarder)}</p><button class="bench-btn" data-exp="${i}">▶ Faire l'expérience</button></details>`).join('')}
          </div>
          <div class="bench-card"><h3>Décollage</h3><div id="bench-asc-out">${state.asc || '<i>Lancez le décollage pour voir les courbes, les critères et les marges.</i>'}</div></div>
          <div class="bench-card"><h3>Retour au sol</h3><div id="bench-ret-out">${state.ret || '<i>Lancez le retour pour voir la trajectoire et les critères de pose.</i>'}</div></div>
          <div class="bench-card"><h3>Défis</h3>${challengesHtml()}</div>
          <div class="bench-card"><h3>Quelles hypothèses comptent le plus ?</h3><button class="bench-btn" id="bench-sens">🎯 Classer les hypothèses</button><div id="bench-sens-out" style="margin-top:6px">${sensHtml()}</div></div>
          <div class="bench-card"><h3>Carte des gains kp × kd (décollage)</h3><button class="bench-btn" id="bench-map">🗺 Calculer la carte (≈ 15 s)</button><div id="bench-map-out" style="margin-top:6px">${mapHtml()}</div></div>
          <div class="bench-card"><h3>Carte de la loi d'atterrissage (retour)</h3><button class="bench-btn" id="bench-lmap">🗺 Calculer la carte</button><div id="bench-lmap-out" style="margin-top:6px">${landMapHtml()}</div></div>
          <div class="bench-card"><h3>Robustesse du réglage</h3><div id="bench-rob-out">${state.rob || '<i>Le test de robustesse rejoue le réglage avec des écarts de gains, de retard, de coupe-bande, de vent, de masse, de poussée et de traînée, et dit combien de cas restent conformes.</i>'}</div></div>
          <div class="bench-card"><h3>Robustesse du réglage</h3><div id="bench-rob-out">${state.rob || '<i>Le test de robustesse rejoue le réglage avec des écarts de gains, de retard, de coupe-bande, de vent, de masse, de poussée et de traînée, et dit combien de cas restent conformes.</i>'}</div></div>
          <div class="bench-card"><h3>Réglages gardés pour comparaison (${saved.length})</h3><div id="bench-compare-out"></div>
            <div><button class="bench-btn" id="bench-save">💾 Garder ce réglage (avec ses derniers résultats)</button><button class="bench-btn" id="bench-clear">Effacer la liste</button><button class="bench-btn" id="bench-export">⬇ Exporter (JSON)</button><button class="bench-btn" id="bench-import">⬆ Importer</button><button class="bench-btn" id="bench-csv">⬇ CSV du dernier calcul</button><button class="bench-btn" id="bench-compare">📈 Superposer sur les courbes (réglage courant + gardés du même appareil)</button><input type="file" id="bench-file" accept="application/json" style="display:none"/></div>
            ${saved.length ? `<table class="bench-table"><thead><tr><th>Nom</th><th>Appareil</th><th>kp / kd / f₀ / ζ_d / vent</th><th>Décollage</th><th>Retour</th></tr></thead><tbody>${saved.map((r) => `<tr><td>${esc(r.name)}${r.opts ? `<br><small>${esc(r.opts)}</small>` : ''}</td><td>${r.veh === 'micro' ? 'micro' : 'Falcon 9'}</td><td>${r.gains.kp} / ${r.gains.kd} / ${r.gains.notchF0Hz} / ${r.gains.notchZetaDen} / ${r.gains.windMS} m/s</td><td>${r.asc ? `${r.asc.ok ? 'conforme' : 'hors critères'} · ${r.asc.alt.toFixed(1)} km · α ${r.asc.maxAlpha.toFixed(1)}° · β ${r.asc.maxBeta.toFixed(2)}° · marges ${esc(r.asc.marginsOk)}` : '—'}</td><td>${r.ret ? `${esc(r.ret.outcome)} · ${r.ret.v.toFixed(2)} m/s · ${r.ret.vlat.toFixed(2)} m/s lat. · ${r.ret.x.toFixed(1)} m` : '—'}</td></tr>`).join('')}</tbody></table>` : '<p style="font-size:.8rem;color:var(--muted)">Lancez un décollage ou un retour puis gardez le réglage pour le comparer à d\'autres.</p>'}
          </div>
          <div class="bench-card"><h3>Hypothèses utilisées par cet appareil (${hyp.length})</h3>
            <p style="font-size:.78rem;color:var(--muted)">Les valeurs ci-dessous n'ont pas de source constructeur : les résultats sont cohérents et démontrables, pas validés contre un vol réel.</p>
            <table class="bench-table bench-hyp"><thead><tr><th>Hypothèse</th><th>Valeur</th><th>Plage / limite mesurée</th><th>Effet mesuré</th><th>Fiche</th></tr></thead><tbody>${hyp.map((h) => `<tr><td>${esc(h.description)}</td><td>${esc(h.valeur)}</td><td>${esc(h.plage)}</td><td>${esc(h.effetMesure)}</td><td>${esc(h.fiche)}</td></tr>`).join('')}</tbody></table></div>
        </div>
      </div>`;
    persistState();
    root.querySelectorAll<HTMLButtonElement>('button[data-exp]').forEach((b) => {
      b.onclick = () => {
        const e = EXPERIENCES[Number(b.dataset['exp'])]!;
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
      void navigator.clipboard?.writeText(url).then(() => { badge.textContent = 'lien copié'; }, () => { badge.textContent = 'lien dans la barre d\'adresse'; });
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
    (root.querySelector('#bench-save') as HTMLButtonElement).onclick = () => { saved.push({ name: `Réglage ${saved.length + 1}`, opts: [useSensor ? `capteur ${sensor.delayMs} ms` : '', useFail && veh === 'falcon9' ? 'panne moteur' : '', useServo ? `servo ${servoHz} Hz` : ''].filter(Boolean).join(', '), veh, gains: { ...gains }, land: { ...land }, asc: last.asc, ret: last.ret }); persist(); render(); };
    (root.querySelector('#bench-export') as HTMLButtonElement).onclick = () => download('reglages-banc-fusee.json', JSON.stringify({ schema: 'banc-reglages/1', reglages: saved }, null, 2), 'application/json');
    (root.querySelector('#bench-import') as HTMLButtonElement).onclick = () => (root.querySelector('#bench-file') as HTMLInputElement).click();
    (root.querySelector('#bench-file') as HTMLInputElement).onchange = (e) => {
      const f = (e.target as HTMLInputElement).files?.[0]; if (!f) return;
      void f.text().then((t) => { try { const j = JSON.parse(t) as { schema?: string; reglages?: Saved[] }; if (j.schema === 'banc-reglages/1' && Array.isArray(j.reglages)) { saved = saved.concat(j.reglages.filter((r) => r && (r.veh === 'micro' || r.veh === 'falcon9') && r.gains && r.land)); persist(); render(); } else badge.textContent = 'fichier non reconnu'; } catch { badge.textContent = 'fichier illisible'; } });
    };
    (root.querySelector('#bench-csv') as HTMLButtonElement).onclick = () => { if (!lastSeries) { badge.textContent = 'aucun calcul à exporter'; return; } download(`${lastSeries.name}.csv`, [lastSeries.header.join(';'), ...lastSeries.rows.map((r) => r.join(';'))].join('\n'), 'text/csv'); };
    (root.querySelector('#bench-compare') as HTMLButtonElement).onclick = () => {
      const out = root.querySelector('#bench-compare-out') as HTMLElement;
      const sets = [{ name: 'courant', g: gains }, ...saved.filter((r) => r.veh === veh).slice(-4).map((r) => ({ name: r.name, g: r.gains }))];
      if (sets.length < 2) { out.innerHTML = '<i>Gardez d\'abord au moins un réglage de cet appareil.</i>'; return; }
      badge.textContent = 'superposition…';
      setTimeout(() => {
        const palette = ['#38bdf8', '#fbbf24', '#34d399', '#c084fc', '#f87171'];
        const runs = sets.map((x) => ({ name: x.name, r: runAscentBench(DATA[veh], x.g, 100, options()) }));
        const t = runs[0]!.r.t;
        out.innerHTML = `<div class="bench-charts">${chart('Altitude [km] (superposition)', t, runs.map((x, i) => ({ name: x.name, y: x.r.altKm, color: palette[i % 5]! })), 't [s]')}${chart('Incidence [°] (superposition)', t, runs.map((x, i) => ({ name: x.name, y: x.r.alphaDeg, color: palette[i % 5]! })), 't [s]')}${chart('Braquage [°] (superposition)', t, runs.map((x, i) => ({ name: x.name, y: x.r.betaDeg, color: palette[i % 5]! })), 't [s]')}</div><p style="font-size:.75rem;color:var(--muted)">${runs.map((x, i) => `<span style="color:${palette[i % 5]}">■</span> ${esc(x.name)} : ${x.r.ok ? 'conforme' : 'hors critères'}, ${x.r.kpis.altKm.toFixed(1)} km, α ${x.r.kpis.maxAlphaDeg.toFixed(1)}°`).join(' · ')}. Les options actuellement cochées s'appliquent à tous.</p>`;
        badge.textContent = 'superposition tracée';
      }, 20);
    };
    (root.querySelector('#bench-clear') as HTMLButtonElement).onclick = () => { saved = []; persist(); render(); };
    (root.querySelector('#bench-asc') as HTMLButtonElement).onclick = () => {
      badge.textContent = 'calcul du décollage…';
      setTimeout(() => {
        const r = runAscentBench(DATA[veh], gains, 100, options());
        const k = r.kpis;
        lastSeries = { name: `decollage-${veh}`, header: ['t_s', 'altitude_km', 'incidence_deg', 'braquage_deg', 'q_kPa'], rows: r.t.map((t, i) => [t, r.altKm[i]!, r.alphaDeg[i]!, r.betaDeg[i]!, r.qKpa[i]!]) };
        last.asc = { ok: r.ok, alt: k.altKm, maxQ: k.maxQKpa, maxAlpha: k.maxAlphaDeg, maxBeta: k.maxBetaDeg, marginsOk: r.margins ? `${r.margins.filter((m) => m.compliant).length}/${r.margins.length}` : 'n/d' };
        const margins = r.margins ? `<h4>Marges aux points de vol (programmation par l'autorité)</h4><table class="bench-table"><thead><tr><th>Point</th><th>Source</th><th>Gain bas</th><th>Gain haut</th><th>Phase</th><th>Retard</th><th title="Alerte informative : la courbe de Nichols pénètre le gabarit ±6 dB / ±30° (n'entre pas dans les critères)">Nichols</th><th></th></tr></thead><tbody>${r.margins.map((m) => `<tr><td>${esc(m.point.name)}</td><td>${esc(m.point.source)}</td><td>${Number.isFinite(m.margins.lfgmDb) ? m.margins.lfgmDb.toFixed(1) : '∞'} dB</td><td>${m.margins.hfgmDb.toFixed(1)} dB</td><td>${m.margins.phaseMarginDeg.toFixed(1)}°</td><td>${m.margins.delayMarginMs.toFixed(0)} ms</td><td>${m.nichols.hit ? `<span class="badge warn" title="profondeur ${m.nichols.depth.toFixed(2)} à ${m.nichols.freqHz.toFixed(2)} Hz">alerte</span>` : '—'}</td><td><span class="badge ${m.compliant ? 'ok' : 'warn'}">${m.compliant ? 'conforme' : 'hors critère'}</span></td></tr>`).join('')}</tbody></table>` : '<p style="font-size:.8rem;color:var(--muted)">Marges en plusieurs points de vol : disponibles pour le micro-lanceur seulement.</p>';
        state.asc = `<div><span class="badge ${r.ok ? 'ok' : 'err'}">${r.ok ? 'décollage conforme' : 'décollage hors critères'}</span> altitude ${k.altKm.toFixed(1)} km · vitesse ${k.speedMS.toFixed(0)} m/s · q max ${k.maxQKpa.toFixed(1)} kPa · masse ${k.massKg.toFixed(0)} kg</div>${criteriaTable(r.criteria)}<div class="bench-charts">${chart('Altitude [km]', r.t, [{ name: 'altitude', y: r.altKm, color: '#38bdf8' }], 't [s]')}${chart('Incidence [°] et braquage [°]', r.t, [{ name: 'incidence', y: r.alphaDeg, color: '#fbbf24' }, { name: 'braquage', y: r.betaDeg, color: '#34d399' }], 't [s]')}${chart('Pression dynamique [kPa]', r.t, [{ name: 'q', y: r.qKpa, color: '#c084fc' }], 't [s]')}</div>${margins}`;
        badge.textContent = r.ok ? 'décollage conforme' : 'décollage hors critères';
        (root.querySelector('#bench-asc-out') as HTMLElement).innerHTML = state.asc;
      }, 20);
    };
    const robTable = (title: string, r: RobustnessReport): string => `<div><b>${esc(title)}</b> : <span class="badge ${r.nOk === r.n ? 'ok' : r.nOk >= r.n * 0.7 ? 'warn' : 'err'}">${r.nOk} cas conformes sur ${r.n}</span></div><table class="bench-table"><thead><tr><th>Cas</th><th>Résultat</th><th></th></tr></thead><tbody>${r.cases.map((c) => `<tr><td>${esc(c.label)}</td><td>${esc(c.detail)}</td><td><span class="badge ${c.ok ? 'ok' : 'err'}">${c.ok ? 'ok' : 'hors critère'}</span></td></tr>`).join('')}</tbody></table>`;
    const bindMap = (): void => { root.querySelectorAll<HTMLTableCellElement>('#bench-map-table td[data-kp]').forEach((td) => { td.onclick = () => { gains = { ...gains, kp: Number(td.dataset['kp']), kd: Number(td.dataset['kd']) }; render(); }; }); };
    bindMap();
    (root.querySelector('#bench-map') as HTMLButtonElement).onclick = () => {
      badge.textContent = 'carte en calcul…'; const out = root.querySelector('#bench-map-out') as HTMLElement; out.innerHTML = '<progress id="map-prog" max="1" value="0" style="width:100%"></progress>';
      void inWorker<GainMap>({ task: 'gainMap', veh, gains: { ...gains }, kpMult: [...GAIN_MAP_MULTIPLIERS], kdMult: [...GAIN_MAP_MULTIPLIERS] }, (p) => { const el = root.querySelector('#map-prog') as HTMLProgressElement | null; if (el) el.value = p; }).then((m) => { gainMap = m; mapVeh = veh; badge.textContent = `carte : ${m.nConforme} conformes`; out.innerHTML = mapHtml(); bindMap(); }, (err) => { out.innerHTML = `<i>erreur : ${esc(String(err))}</i>`; });
    };
    const bindLMap = (): void => { root.querySelectorAll<HTMLTableCellElement>('#bench-lmap-table td[data-tilt]').forEach((td) => { td.onclick = () => { land = { ...land, maxTiltDeg: Number(td.dataset['tilt']), lateralLeadS: Number(td.dataset['lead']) }; render(); }; }); };
    bindLMap();
    root.querySelectorAll<HTMLButtonElement>('button[data-ch]').forEach((b) => {
      b.onclick = () => {
        const c = CHALLENGES.find((x) => x.id === b.dataset['ch'])!;
        if (c.veh !== veh) { challengeMsg[c.id] = `Ce défi se joue avec ${c.veh === 'micro' ? 'le micro-lanceur' : 'le Falcon 9'} : changez d'appareil (ou appliquez la solution connue).`; render(); return; }
        badge.textContent = 'défi en calcul…'; challengeMsg[c.id] = 'calcul en cours…'; (b.parentElement!.querySelector('div') as HTMLElement).textContent = 'calcul en cours…';
        void inWorker<{ ok: boolean; detail: string }>({ task: 'challenge', veh, challengeId: c.id, gains: { ...gains }, land: { ...land } }).then((r) => {
          challengeMsg[c.id] = `${r.ok ? '✔ Réussi' : '✘ Pas encore'} — ${r.detail}`; if (r.ok) { wins[c.id] = true; try { localStorage.setItem('fusee-banc-defis', JSON.stringify(wins)); } catch { /* stockage indisponible */ } }
          badge.textContent = r.ok ? 'défi réussi' : 'défi non réussi'; render();
          (root.querySelector(`button[data-ch="${c.id}"]`)?.closest('details') as HTMLDetailsElement | null)?.setAttribute('open', '');
        });
      };
    });
    root.querySelectorAll<HTMLButtonElement>('button[data-sol]').forEach((b) => {
      b.onclick = () => { const c = CHALLENGES.find((x) => x.id === b.dataset['sol'])!; const sol = solutionSetting(c)!; veh = c.veh; gains = sol.gains; land = sol.land; challengeMsg[c.id] = 'Solution appliquée : lancez « Tester mon réglage ».'; render(); (root.querySelector(`button[data-ch="${c.id}"]`)?.closest('details') as HTMLDetailsElement | null)?.setAttribute('open', ''); };
    });
    (root.querySelector('#bench-sens') as HTMLButtonElement).onclick = () => {
      badge.textContent = 'classement en calcul…'; const out = root.querySelector('#bench-sens-out') as HTMLElement; out.innerHTML = '<progress style="width:100%"></progress>';
      void inWorker<SensitivityRow[]>({ task: 'sensitivity', veh }).then((r) => { sens = r; sensVeh = veh; badge.textContent = `plus sensible : ${r[0]!.label}`; out.innerHTML = sensHtml(); }, (err) => { out.innerHTML = `<i>erreur : ${esc(String(err))}</i>`; });
    };
    (root.querySelector('#bench-lmap') as HTMLButtonElement).onclick = () => {
      badge.textContent = 'carte du retour en calcul…'; const out = root.querySelector('#bench-lmap-out') as HTMLElement; out.innerHTML = '<progress style="width:100%"></progress>';
      void inWorker<LandingMap>({ task: 'landingMap', veh, land: { ...land } }).then((m) => { landMap = m; landMapVeh = veh; badge.textContent = `carte du retour : ${m.nAll} cases 3/3`; out.innerHTML = landMapHtml(); bindLMap(); }, (err) => { out.innerHTML = `<i>erreur : ${esc(String(err))}</i>`; });
    };
    const showRob = (title: string, r: RobustnessReport): void => { state.rob = robTable(title, r); badge.textContent = 'robustesse calculée'; const o = root.querySelector('#bench-rob-out') as HTMLElement; o.innerHTML = state.rob; o.scrollIntoView({ behavior: 'smooth', block: 'start' }); };
    (root.querySelector('#bench-rob-asc') as HTMLButtonElement).onclick = () => { badge.textContent = 'robustesse du décollage…'; (root.querySelector('#bench-rob-out') as HTMLElement).innerHTML = '<progress style="width:100%"></progress>'; void inWorker<RobustnessReport>({ task: 'robAscent', veh, gains: { ...gains } }).then((r) => showRob('Décollage', r)); };
    (root.querySelector('#bench-rob-ret') as HTMLButtonElement).onclick = () => { badge.textContent = 'robustesse du retour…'; (root.querySelector('#bench-rob-out') as HTMLElement).innerHTML = '<progress style="width:100%"></progress>'; void inWorker<RobustnessReport>({ task: 'robReturn', veh, land: { ...land } }).then((r) => showRob('Retour', r)); };
    (root.querySelector('#bench-ret') as HTMLButtonElement).onclick = () => {
      badge.textContent = 'calcul du retour…';
      setTimeout(() => {
        const r = runReturnBench(DATA[veh], land);
        lastSeries = { name: `retour-${veh}`, header: ['t_s', 'altitude_km', 'vitesse_verticale_m_s', 'ecart_cible_m', 'inclinaison_rad', 'manette'], rows: r.t.map((t, i) => [t, r.zKm[i]!, r.vzMS[i]!, r.xM[i]!, r.thetaRad[i]!, r.throttle[i]!]) };
        last.ret = { ok: r.ok, outcome: r.result.outcome, v: r.result.vContactMS, vlat: r.result.vxContactMS, x: r.result.xContactM };
        state.ret = `<div><span class="badge ${r.ok ? 'ok' : 'err'}">${r.ok ? 'pose conforme' : 'pose hors critères'}</span> issue : ${esc(r.result.outcome)} · ergols utilisés ${r.result.propellantUsedKg.toFixed(0)} kg · allumage à ${r.result.ignitionAltM?.toFixed(0) ?? '—'} m</div>${criteriaTable(r.criteria)}<div id="bench-anim" style="margin-top:8px"></div><div class="bench-charts">${chart('Altitude [km]', r.t, [{ name: 'altitude', y: r.zKm, color: '#38bdf8' }], 't [s]')}${chart('Vitesse verticale [m/s]', r.t, [{ name: 'vitesse verticale', y: r.vzMS, color: '#fbbf24' }], 't [s]')}${chart('Écart à la cible [m]', r.t, [{ name: 'x', y: r.xM, color: '#34d399' }], 't [s]')}</div>`;
        badge.textContent = r.ok ? 'pose conforme' : 'pose hors critères';
        (root.querySelector('#bench-ret-out') as HTMLElement).innerHTML = state.ret;
        mountReturnAnimation(root.querySelector('#bench-anim') as HTMLElement, r, DATA[veh].returnSpec.stageLengthM);
      }, 20);
    };
  };
  let restored: ReturnType<typeof decodeBenchSetting> = null;
  try { const t = localStorage.getItem('fusee-banc-etat'); if (t && !window.location.hash.startsWith('#r=')) restored = decodeBenchSetting(t); } catch { restored = null; }
  const hash = window.location.hash.startsWith('#r=') ? decodeBenchSetting(window.location.hash.slice(3)) : restored;
  if (hash) { groundGuid = hash.options.groundGuidance === true; veh = hash.veh; gains = hash.gains; land = hash.land; useSensor = Boolean(hash.options.sensor); if (hash.options.sensor) sensor = { ...hash.options.sensor }; useFail = Boolean(hash.options.engineFailure); if (hash.options.engineFailure) fail = { ...hash.options.engineFailure }; useServo = Boolean(hash.options.servoBandwidthHz); if (hash.options.servoBandwidthHz) servoHz = hash.options.servoBandwidthHz; }
  render();
}
