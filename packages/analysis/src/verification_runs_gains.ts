/**
 * Épreuves du gabarit de Nichols et de la programmation de gain (fiche 72). Types seulement importés de verification_runs.ts.
 */
import { DIAG_INDEX, type ScenarioSpec } from '@projetfusee/specs';
import { BiquadNotchFilter, CoupledFlexibleRocket, DEFAULT_EMA_PARAMS, DEFAULT_FLEX_PARAMS, EmaActuator5thOrder, RocketKernel, buildFalcon9AscentPropulsionTable } from '@projetfusee/kernel';
import { GravityTurnController } from '@projetfusee/gnc';
import type { VerifChart, VerifResult, VerifRow } from './verification_runs.js';
import { DEFAULT_FALCON9_ASCENT_PARAMS as P9, PRESET_PHYSICS_N3 } from './artifacts_builder.js';
import { computeNicholsExclusionTemplate, evaluateClosedLoopSpectrum17, evaluateNicholsAlert } from './margins.js';
import { getMonteCarloFalcon9 } from './verification_runs_montecarlo.js';

void BiquadNotchFilter;
const sci = (v: number, d = 3) => (Number.isFinite(v) ? v.toExponential(d) : String(v));
function rowMax(label: string, measured: number, limit: number, unit: string, reference?: string): VerifRow {
  const ok = Math.abs(measured) <= limit;
  const margin = Math.abs(measured) > 0 ? limit / Math.abs(measured) : Infinity;
  return { label, value: `${sci(measured)} ${unit}`.trim(), reference, tolerance: `≤ ${sci(limit, 1)} ${unit}`.trim(), margin: Number.isFinite(margin) ? `×${margin >= 100 ? margin.toExponential(1) : margin.toFixed(1)}` : '∞', verdict: ok ? 'pass' : 'fail' };
}
function toCsv(charts: VerifChart[], rows: VerifRow[]): string {
  const lines: string[] = ['# lignes', 'label;valeur;reference;tolerance;marge;verdict'];
  for (const r of rows) lines.push([r.label, r.value, r.reference ?? '', r.tolerance ?? '', r.margin ?? '', r.verdict].join(';'));
  for (const c of charts) {
    lines.push('', `# ${c.title}`, `${c.xLabel};${c.series.map((s) => s.name).join(';')}`);
    const n = Math.max(...c.series.map((s) => s.x.length));
    for (let i = 0; i < n; i += 1) lines.push([c.series[0]!.x[i] ?? '', ...c.series.map((s) => s.y[i] ?? '')].join(';'));
  }
  return lines.join('\n');
}
function finish(id: string, t0: number, rows: VerifRow[], charts: VerifChart[], steps: string[] = []): VerifResult {
  const pass = rows.every((r) => r.verdict !== 'fail');
  return { id, rows, charts, steps, pass, ms: Math.round(performance.now() - t0), csv: toCsv(charts, rows) };
}

type Pt = { phaseDeg: number; gainDb: number };
/** Point dans un polygone : lancer de rayon (indépendant du code). */
function inside(poly: readonly Pt[], p: Pt): boolean {
  let c = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i, i += 1) {
    const a = poly[i]!, b = poly[j]!;
    if ((a.gainDb > p.gainDb) !== (b.gainDb > p.gainDb) && p.phaseDeg < ((b.phaseDeg - a.phaseDeg) * (p.gainDb - a.gainDb)) / (b.gainDb - a.gainDb) + a.phaseDeg) c = !c;
  }
  return c;
}
const area = (poly: readonly Pt[]): number => { let s = 0; for (let i = 0; i < poly.length; i += 1) { const a = poly[i]!, b = poly[(i + 1) % poly.length]!; s += a.phaseDeg * b.gainDb - b.phaseDeg * a.gainDb; } return Math.abs(s) / 2; };

// ---------------------------------------------------------------------------------------------------------------- gabarit de Nichols
const GAINS = { kp: 1.2, kd: 0.9, notchF0Hz: 3.6, notchZetaNum: 0.02, notchZetaDen: 0.9 };
function runNichols(): VerifResult {
  const t0 = performance.now();
  const rows: VerifRow[] = [];
  const T = computeNicholsExclusionTemplate();
  rows.push({ label: 'Centre critique du gabarit : (−180°, 0 dB), 8 sommets', value: `(${T.criticalPhaseDeg}°, ${T.criticalGainDb} dB), ${T.polygon.length} sommets`, tolerance: '(−180°, 0 dB), 8 sommets', verdict: T.criticalPhaseDeg === -180 && T.criticalGainDb === 0 && T.polygon.length === 8 ? 'pass' : 'fail' });
  // forme : ellipse de demi-axes 30° et 6 dB
  const ell = (p: Pt) => ((p.phaseDeg + 180) / 30) ** 2 + (p.gainDb / 6) ** 2;
  const cardinal = T.polygon.filter((p) => Math.abs(p.phaseDeg + 180) === 30 || Math.abs(p.gainDb) === 6);
  const v = T.polygon.map(ell);
  rows.push(rowMax('Les 4 sommets cardinaux (±30° à 0 dB, ±6 dB à −180°) sont exactement sur l\'ellipse de demi-axes 30° et 6 dB', Math.max(...cardinal.map((p) => Math.abs(ell(p) - 1))), 1e-12, ''));
  rows.push({ label: 'Les 4 sommets intermédiaires (±25,5°, ±3,3 dB) par rapport à l\'ellipse', value: `valeur de l'ellipse ${Math.min(...v.filter((x) => Math.abs(x - 1) > 1e-9)).toFixed(4)} à ${Math.max(...v).toFixed(4)}`, tolerance: 'entre 1,00 et 1,05 (au plus 5 % à l\'extérieur)', verdict: Math.min(...v) >= 1 - 1e-12 && Math.max(...v) <= 1.05 ? 'pass' : 'fail', reference: 'sommets à 2,5 % au-delà de l\'ellipse, mais les arêtes la coupent : le polygone est un peu moins vaste qu\'elle' });
  const A = area(T.polygon);
  const Ae = Math.PI * 30 * 6;
  rows.push(rowMax('Aire du polygone contre celle de l\'ellipse π·30·6 (l\'octogone est entièrement à l\'intérieur de l\'ellipse sauf aux 8 sommets : 11 % moins vaste)', A / Ae - 1, 0.12, '(relatif)', `polygone ${A.toFixed(1)} °·dB, ellipse ${Ae.toFixed(1)} °·dB, losange de mêmes demi-axes ${(2 * 30 * 6).toFixed(0)} °·dB : l\'octogone est entre les deux ; la forme exacte du gabarit « NASA/ESA » n\'a pas été retrouvée dans une source`));
  const sym = T.polygon.every((p) => T.polygon.some((q) => Math.abs(q.phaseDeg - (-360 - p.phaseDeg)) < 1e-9 && Math.abs(q.gainDb - p.gainDb) < 1e-9) && T.polygon.some((q) => Math.abs(q.phaseDeg - p.phaseDeg) < 1e-9 && Math.abs(q.gainDb + p.gainDb) < 1e-9));
  rows.push({ label: 'Symétrie du polygone autour de la phase −180° et de l\'axe 0 dB', value: sym ? 'symétrique' : 'NON symétrique', tolerance: 'symétrique', verdict: sym ? 'pass' : 'fail' });
  const T2 = computeNicholsExclusionTemplate(3, 15);
  rows.push(rowMax('Paramètres (3 dB, 15°) : sommets cardinaux à ±15° et ±3 dB', Math.max(...T2.polygon.filter((p) => Math.abs(p.phaseDeg + 180) === 15 || Math.abs(p.gainDb) === 3).map((p) => Math.abs((((p.phaseDeg + 180) / 15) ** 2 + (p.gainDb / 3) ** 2) - 1))), 1e-12, ''));
  const pts: Array<[Pt, boolean]> = [[{ phaseDeg: -180, gainDb: 0 }, true], [{ phaseDeg: -180, gainDb: 5.9 }, true], [{ phaseDeg: -180, gainDb: 6.1 }, false], [{ phaseDeg: -151, gainDb: 0 }, true], [{ phaseDeg: -149, gainDb: 0 }, false], [{ phaseDeg: -100, gainDb: 0 }, false], [{ phaseDeg: -165, gainDb: 5 }, false], [{ phaseDeg: -170, gainDb: 3 }, true]];
  const wrong = pts.filter(([p, want]) => inside(T.polygon, p) !== want).length;
  rows.push({ label: 'Appartenance de huit points au polygone (lancer de rayon écrit ici)', value: `${wrong} erreur${wrong > 1 ? 's' : ''}`, tolerance: '0', verdict: wrong === 0 ? 'pass' : 'fail' });
  // intégration à la boucle fermée
  const rocket = new CoupledFlexibleRocket(DEFAULT_FLEX_PARAMS, { aeroEnabled: true, dampingEnabled: true, sloshEnabled: true, distributedAeroFlex: false });
  const ema = new EmaActuator5thOrder({ ...DEFAULT_EMA_PARAMS, tauCoulomb: 0 });
  const penetration = (k: number): { hit: boolean; depth: number; f: number; ph: number; g: number } => {
    const sp = evaluateClosedLoopSpectrum17(rocket, ema, { ...GAINS, kp: GAINS.kp * k, kd: GAINS.kd * k }, true, 4000);
    let best = { hit: false, depth: 0, f: 0, ph: 0, g: 0 };
    for (const q of sp.nichols) { const ph = ((q.phaseUnwrappedDeg % 360) + 360) % 360 - 360; for (const pp of [ph, ph - 360, ph + 360]) { const e = ell({ phaseDeg: pp, gainDb: q.gainDb }); if (e < 1 && inside(T.polygon, { phaseDeg: pp, gainDb: q.gainDb }) && 1 - e > best.depth) best = { hit: true, depth: 1 - e, f: q.freqHz, ph: q.phaseUnwrappedDeg, g: q.gainDb }; } }
    return best;
  };
  const mm = evaluateClosedLoopSpectrum17(rocket, ema, GAINS, true, 4).margins;
  const nom = penetration(1);
  rows.push({ label: `Courbe de Nichols du micro-lanceur nominal (marges scalaires : LFGM ${mm.lfgmDb.toFixed(1)} dB, HFGM ${mm.hfgmDb.toFixed(1)} dB, PM ${mm.phaseMarginDeg.toFixed(1)}°, toutes au-dessus de 6 dB et 30°) contre le gabarit`, value: nom.hit ? `PÉNÈTRE le gabarit à ${nom.f.toFixed(2)} Hz (phase ${nom.ph.toFixed(0)}°, gain ${nom.g.toFixed(1)} dB)` : 'ne pénètre pas', reference: 'le gabarit est plus sévère que les marges scalaires : la boucle de résonance de flexion passe à moins de 6 dB du point critique autour de −190° bien que le franchissement de −180° soit à −7,7 dB ; ce critère ne figure pas dans les épreuves de marges', verdict: 'info' });
  // alerte du noyau d'analyse (fiche 80) contre la pénétration recalculée ici, pour sept échelles de gain
  let alertDiff = 0; let alertHits = 0; let alertMiss = 0; let stableChanged = 0;
  for (const k of [0.3, 0.5, 0.75, 1, 1.25, 1.5, 2]) {
    const g = { ...GAINS, kp: GAINS.kp * k, kd: GAINS.kd * k };
    const sp = evaluateClosedLoopSpectrum17(rocket, ema, g, true, 4000);
    const ref = penetration(k);
    if (sp.nicholsAlert.hit !== ref.hit) alertDiff += 1;
    if (ref.hit) { alertHits += 1; alertDiff += Math.abs(sp.nicholsAlert.depth - ref.depth) > 1e-9 ? 1 : 0; } else alertMiss += 1;
    if (sp.margins.stable !== evaluateClosedLoopSpectrum17(rocket, ema, g, true, 4).margins.stable) stableChanged += 1;
  }
  rows.push({ label: 'Alerte du gabarit de Nichols (evaluateNicholsAlert, ajoutée le 13/12) contre la pénétration recalculée ici : sept échelles de gain de 0,3 à 2', value: `${alertDiff} divergence${alertDiff > 1 ? 's' : ''} (${alertHits} cas avec pénétration, ${alertMiss} sans)`, tolerance: '0 divergence, des cas des deux sortes', verdict: alertDiff === 0 && alertHits > 0 && alertMiss > 0 ? 'pass' : 'fail', reference: 'l\'alerte est INFORMATIVE : elle ne change ni « stable » ni les critères de conformité (décision de Fred)' });
  rows.push({ label: 'L\'alerte ne modifie pas le verdict de stabilité (même gain, résolution fréquentielle différente)', value: `${stableChanged} changement${stableChanged > 1 ? 's' : ''}`, tolerance: '0', verdict: stableChanged === 0 ? 'pass' : 'fail' });
  // gain réduit jusqu'à ce que la courbe sorte du gabarit (balayage puis bissection)
  let hiK = 1, loK = 1;
  for (let k = 1; k > 0.3; k -= 0.05) { if (!penetration(k).hit) { loK = k; break; } hiK = k; }
  for (let i = 0; i < 14; i += 1) { const mid = 0.5 * (hiK + loK); if (penetration(mid).hit) hiK = mid; else loK = mid; }
  rows.push({ label: `Gain relatif nécessaire pour que la courbe sorte du gabarit : k_sortie = ${loK.toFixed(3)} (${(20 * Math.log10(loK)).toFixed(1)} dB)`, value: `à 0,98·k_sortie : ${penetration(0.98 * loK).hit ? 'pénètre' : 'ne pénètre pas'} ; à 1,02·k_sortie : ${penetration(1.02 * loK).hit ? 'pénètre' : 'ne pénètre pas'}`, tolerance: 'ne pénètre pas à 0,98·k ; pénètre à 1,02·k (le gabarit est franchi de façon monotone)', verdict: !penetration(0.98 * loK).hit && penetration(1.02 * loK).hit ? 'pass' : 'fail', reference: 'avec le réglage de l\'épreuve, il faut baisser le gain de boucle de ' + (-20 * Math.log10(loK)).toFixed(1) + ' dB pour satisfaire le gabarit' });
  const firstF = evaluateClosedLoopSpectrum17(rocket, ema, GAINS, true, 50).nichols[0]!.freqHz;
  rows.push({ label: 'Plage de fréquences de la courbe de Nichols tracée par le noyau d\'analyse', value: `commence à ${firstF.toFixed(2)} Hz`, reference: 'la paire instable en boucle ouverte, où se situe la marge de GAIN BAS, est à 0,046 Hz (valeurs propres à 0,95·k_bas, fiche 64) : la courbe tracée (0,08 à 25 Hz) ne montre pas le franchissement de −180° qui définit le gain bas ; seule la marge de gain haut et la marge de phase sont lisibles sur le diagramme', verdict: 'info' });
  const spec = evaluateClosedLoopSpectrum17(rocket, ema, GAINS, true, 600);
  let jump = 0;
  for (let i = 1; i < spec.nichols.length; i += 1) jump = Math.max(jump, Math.abs(spec.nichols[i]!.phaseUnwrappedDeg - spec.nichols[i - 1]!.phaseUnwrappedDeg));
  rows.push(rowMax('Phase déroulée de la courbe de Nichols : saut maximal entre deux points consécutifs (600 points de 0,08 à 25 Hz)', jump, 180, '°', 'une phase déroulée ne doit jamais sauter de 180° ou plus'));
  // phase au croisement 0 dB = −180° + marge de phase
  let best: { gainDb: number; phase: number } | null = null;
  for (const q of spec.nichols) if (!best || Math.abs(q.gainDb) < Math.abs(best.gainDb)) best = { gainDb: q.gainDb, phase: q.phaseUnwrappedDeg };
  rows.push({ label: 'Point de la courbe le plus proche de 0 dB : sa phase déroulée comparée à −180° + marge de phase (marge de phase = distance du croisement à −180°)', value: `${best!.phase.toFixed(1)}° pour un gain de ${best!.gainDb.toFixed(2)} dB ; −180° ± PM = ${(-180 - mm.phaseMarginDeg).toFixed(1)}° ou ${(-180 + mm.phaseMarginDeg).toFixed(1)}°`, reference: 'la courbe a plusieurs croisements à 0 dB (rigide, flexion) : la marge annoncée est la plus petite des distances ; vérification qualitative', verdict: 'info' });
  return finish('nic-gabarit', t0, rows, [{ title: 'Gabarit de Nichols (±6 dB, ±30°) et courbe en boucle ouverte du micro-lanceur nominal', xLabel: 'phase [°]', yLabel: 'gain [dB]', series: [{ name: 'gabarit', x: [...T.polygon, T.polygon[0]!].map((p) => p.phaseDeg), y: [...T.polygon, T.polygon[0]!].map((p) => p.gainDb) }, { name: 'courbe', x: spec.nichols.map((q) => q.phaseUnwrappedDeg), y: spec.nichols.map((q) => q.gainDb) }] }]);
}

// ---------------------------------------------------------------------------------------------------------------- transition C² et autorité
function runSchedule(): VerifResult {
  const t0 = performance.now();
  const rows: VerifRow[] = [];
  rows.push({ label: 'Transition quintique entre gains de pas de tir et de vol (ScheduledFlightController, quinticBlend)', value: 'code retiré le 13/12 (décision de Fred, fiche 80)', reference: 'elle était exacte (f(0) = 0, f(1) = 1, f(½) = ½, dérivées nulles aux bornes, 6 mutants détectés : fiche 72) mais aucun vol ne l\'employait ; la programmation de gain des vols est faite par l\'automate (table par état, lissage du premier ordre de 0,7 s) et par l\'autorité de commande', verdict: 'info' });
  // vols Falcon 9 : programmation par l'autorité
  const f9 = getMonteCarloFalcon9();
  if (f9) {
    const prop = buildFalcon9AscentPropulsionTable(f9);
    const fly = (kpScale: number, sched: boolean) => {
      const ctrl = new GravityTurnController({ kp: P9.kp * kpScale, kd: P9.kd * kpScale, ki: P9.ki ?? 0, gainScheduleEnabled: P9.gainScheduleEnabled, gainSchedule: P9.gainSchedule, stateflowEnabled: true, integralLimitRad: 0.08, useNotch: P9.useNotch, notchF0Hz: P9.notchF0Hz, notchZetaNum: P9.notchZetaNum, notchZetaDen: P9.notchZetaDen, towerHeightM: f9.pad.towerHeightM, authorityGainScheduling: sched, betaMaxDeg: P9.betaMaxDeg, tKickS: P9.tKickS, kickDeg: P9.kickDeg, kickDurationS: P9.kickDurationS, azimuthDeg: 90, qBucketStartPa: P9.qBucketStartPa, qLimitPa: P9.qLimitPa, throttleMin: P9.throttleMin, tBucketEndS: P9.tBucketEndS } as never);
      const k = new RocketKernel();
      let v = k.reset(f9, { id: 'GS', title: 'programmation', initial: { latDeg: 28.6, lonDeg: -80.6, altM: 15, azimuthDeg: 90, pitchDeg: 90 }, flags: PRESET_PHYSICS_N3, propulsionMode: 'startup_and_steady', dtInternalS: 0.02, prngSeed: 7 } as unknown as ScenarioSpec, ctrl as never, prop);
      let tip = 0, beta = 0;
      for (let i = 0; i < 400; i += 1) { v = k.step_frame(0.2); tip = Math.max(tip, Math.abs(v.diag[DIAG_INDEX.FLEX_TIP_DEFLECTION_M]!)); beta = Math.max(beta, Math.abs(v.diag[DIAG_INDEX.BETA_PITCH_RAD]!)); }
      return { tipMm: tip * 1000, betaDeg: (beta * 180) / Math.PI };
    };
    const s1 = fly(1, true), f1 = fly(1, false), f05 = fly(0.5, false), f2 = fly(2, false);
    rows.push({ label: 'Falcon 9 (flexion, ballottement, actionneur actifs, 80 s) : déflexion maximale de la pointe, gains nominaux avec et sans programmation par l\'autorité', value: `programmés ${s1.tipMm.toFixed(1)} mm (braquage max ${s1.betaDeg.toFixed(2)}°) ; fixes ${f1.tipMm.toFixed(1)} mm (${f1.betaDeg.toFixed(2)}°)`, tolerance: 'programmés ≤ 0,7 × fixes', verdict: s1.tipMm <= 0.7 * f1.tipMm ? 'pass' : 'fail', reference: 'la programmation par l\'autorité divise la déflexion par 2,2 aux gains nominaux' });
    rows.push({ label: 'Gains fixes multipliés par 0,5 puis par 2 (sans programmation)', value: `×0,5 : ${f05.tipMm.toFixed(1)} mm ; ×2 : ${f2.tipMm.toFixed(1)} mm (braquage max ${f2.betaDeg.toFixed(2)}°)`, reference: 'à gains doublés sans programmation le mode de flexion est excité : 264 mm mesurés ; l\'affirmation de la fiche 41 (« 909 mm avec gains fixes, 4,0 mm programmés ») n\'est pas reproduite aux gains nominaux (4,2 mm contre 1,9 mm) : elle ne vaut que pour des gains fixes beaucoup plus élevés (non précisés), donc à ne plus citer comme un résultat général', verdict: 'info' });
    const scan = [3, 4, 6].map((k) => ({ k, fixe: fly(k, false), prog: fly(k, true) }));
    rows.push({ label: 'Recherche du réglage de la fiche 41 (« 909 mm à gains fixes, 4,0 mm programmés ») : gains nominaux multipliés par 3, 4 et 6, déflexion de pointe sans et avec programmation par l\'autorité', value: scan.map((x) => `×${x.k} : fixes ${x.fixe.tipMm.toFixed(0)} mm (${x.fixe.betaDeg.toFixed(1)}°), programmés ${x.prog.tipMm.toFixed(0)} mm (${x.prog.betaDeg.toFixed(1)}°)`).join(' ; '), reference: 'sert à dire pour quels gains fixes l\'ordre de grandeur de 909 mm apparaît ; la fiche 41 ne précise pas ses gains', verdict: 'info' });
  } else rows.push({ label: 'Vols du Falcon 9 non exécutés (setMonteCarloFalcon9)', value: '—', verdict: 'info' });
  const steps: string[] = [];
  return finish('gs-transition', t0, rows, [], steps);
}

export const GAINS_RUNNERS: Record<string, () => VerifResult> = {
  'nic-gabarit': runNichols,
  'gs-transition': runSchedule,
};
