/**
 * Épreuves du capteur inertiel et de sa contamination par la flexion (fiche 62). Types seulement importés de verification_runs.ts.
 * Le noyau expose au régulateur la pente modale au capteur (ψ_imu·η) et sa dérivée ; ici on la confronte à la formule, aux lois d'échelle,
 * au signe de la correction dans le régulateur et à la théorie de la poutre libre-libre.
 */
import { DEFAULT_N1_FLAGS, STATE_INDEX, type GncObservation, type ScenarioSpec } from '@projetfusee/specs';
import { RocketKernel } from '@projetfusee/kernel';
import { GravityTurnController } from '@projetfusee/gnc';
import type { VerifChart, VerifResult, VerifRow } from './verification_runs.js';
import { freeFreeRoots, freeFreeShape, shapeNorm } from './references_flexion.js';
import { dcmPitchError, dcmYawError, pdLaw } from './references_regulateur.js';
import { sphere } from './verification_runs_nasa.js';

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

/** Constantes de référence du capteur (valeurs d'un véhicule de 19 m et 18,5 t, sans source) : mêmes que le noyau ; seules les LOIS D'ÉCHELLE sont vérifiées. */
const PSI_IMU_REF = [0.002, 0.001] as const;
const scaleLaw = (m0: number, lengthM: number) => Math.sqrt(18_500 / Math.max(m0, 100)) * (19 / Math.max(lengthM, 1));

interface Seen { pitch: number; yaw: number; pitchRate: number; yawRate: number }
/** Vole 1 µs avec un état de flexion imposé et renvoie ce que le noyau expose au régulateur. */
function probe(m0: number, lengthM: number, eta: readonly number[], flags: { flex: boolean; imu: boolean }): Seen | null {
  const base = sphere();
  const veh = { ...base, name: 'IMU', mass: { m0Kg: m0, mDryKg: 0.5 * m0 }, inertia: { fullBodyKgM2: [m0, m0, m0], dryBodyKgM2: [m0, m0, m0] }, geometry: { ...base.geometry, lengthM, diameterM: 1.6 } } as never;
  const sc: ScenarioSpec = { id: 'IMU', title: 'IMU', initial: { latDeg: 10, lonDeg: 0, altM: 400_000, azimuthDeg: 90, pitchDeg: 60, vNed0: [0, 0, 0], omegaB0: [0, 0, 0] }, flags: { ...DEFAULT_N1_FLAGS, atmosphere: false, jetDamping: false, earthJ2: false, earthRotation: false, flexBending3D: flags.flex, imuModalSlope: flags.imu }, propulsionMode: 'none', dtInternalS: 0.004, prngSeed: 1 };
  let seen: Seen | null = null;
  let armed = false;
  const ctrl = { name: 'sonde', reset() {}, compute(o: GncObservation, out: { betaPitchRad: number; betaYawRad: number; throttle: number }) { if (armed && !seen) seen = { pitch: o.imuFlexPitchRad ?? 0, yaw: o.imuFlexYawRad ?? 0, pitchRate: o.imuFlexPitchRateRadS ?? 0, yawRate: o.imuFlexYawRateRadS ?? 0 }; out.betaPitchRad = 0; out.betaYawRad = 0; out.throttle = 0; } };
  const k = new RocketKernel();
  const v = k.reset(veh, sc, ctrl as never);
  if (flags.flex) for (let i = 0; i < 8; i += 1) v.state[STATE_INDEX.FLEX_START + i] = eta[i]!;
  armed = true;
  k.step_frame(1e-6);
  return seen;
}

// ------------------------------------------------------------------------------------------------------------------ formule et échelle
function runFormula(): VerifResult {
  const t0 = performance.now();
  const rows: VerifRow[] = [];
  // état modal [η1y, η̇1y, η2y, η̇2y, η1z, η̇1z, η2z, η̇2z]
  const cases: number[][] = [[1e-3, 0, 0, 0, 0, 0, 0, 0], [0, 0.02, 0, 0, 0, 0, 0, 0], [0, 0, 2e-3, 0.01, 0, 0, 0, 0], [5e-4, -0.01, -1e-3, 0.03, -2e-3, 0.04, 8e-4, -0.02]];
  let e = 0;
  let n = 0;
  for (const [m0, L] of [[18_500, 19], [549_054, 70], [5_000, 8]] as const) {
    const s = scaleLaw(m0, L);
    const p1 = PSI_IMU_REF[0] * s;
    const p2 = PSI_IMU_REF[1] * s;
    for (const c of cases) {
      const o = probe(m0, L, c, { flex: true, imu: true })!;
      const ex = { pitch: p1 * c[0]! + p2 * c[2]!, pitchRate: p1 * c[1]! + p2 * c[3]!, yaw: p1 * c[4]! + p2 * c[6]!, yawRate: p1 * c[5]! + p2 * c[7]! };
      // chaque grandeur est comparée à SA PROPRE valeur (les angles en rad et les vitesses en rad/s ne se normalisent pas ensemble) ; les valeurs nulles par construction exigent 0 exactement
      const pairs: [number, number][] = [[o.pitch, ex.pitch], [o.pitchRate, ex.pitchRate], [o.yaw, ex.yaw], [o.yawRate, ex.yawRate]];
      for (const [mv, ev] of pairs) e = Math.max(e, ev === 0 ? Math.abs(mv) : Math.abs(mv - ev) / Math.abs(ev));
      n += 4;
    }
  }
  rows.push(rowMax('Pente modale au capteur exposée au régulateur (3 véhicules, 4 états de flexion, tangage et lacet, angle et vitesse) contre ψ₁η₁ + ψ₂η₂ avec ψ = ψ_réf·√(18 500/m₀)·(19/L)', e, 1e-9, '(relatif à chaque grandeur)', `${n} grandeurs ; la sonde lit les grandeurs au premier appel du régulateur (étage k1, avant tout avancement) : l'égalité est exacte à l'arrondi. Première version : tolérance 10⁻⁴ avec un justificatif faux (« les états bougent de 10⁻⁶ ») et normalisation par le plus grand terme, mélangeant rad et rad/s : un ψ faux de 10⁻⁴ passait`));
  const off1 = probe(18_500, 19, cases[3]!, { flex: true, imu: false })!;
  const off2 = probe(18_500, 19, cases[3]!, { flex: false, imu: true });
  rows.push({ label: 'Interrupteurs : imuModalSlope désactivé, puis flexBending3D désactivé', value: `contamination avec flag capteur éteint : ${[off1.pitch, off1.yaw, off1.pitchRate, off1.yawRate].map((v) => v.toExponential(1)).join(' ; ')} ; avec flexion éteinte : ${[off2?.pitch, off2?.yaw].map((v) => (v ?? 0).toExponential(1)).join(' ; ')}`, tolerance: 'nulle (exactement 0)', margin: [off1.pitch, off1.yaw, off1.pitchRate, off1.yawRate, off2?.pitch ?? 0, off2?.yaw ?? 0].every((v) => v === 0) ? 'zéro' : 'non nulle', verdict: [off1.pitch, off1.yaw, off1.pitchRate, off1.yawRate, off2?.pitch ?? 0, off2?.yaw ?? 0].every((v) => v === 0) ? 'pass' : 'fail' });
  rows.push({ label: 'Le nom du drapeau annonce « pente modale ET BRUIT »', value: 'AUCUN bruit n\'est implémenté', reference: 'le noyau n\'ajoute ni bruit de mesure, ni biais, ni retard, ni bande passante, ni quantification du capteur : seulement la pente modale ; le nom du drapeau est trompeur (à renommer ou à compléter)', verdict: 'info' });
  // mutants appliqués à la référence, évalués sur un véhicule qui n'est PAS celui de référence (549 t, 70 m) et sur un état à deux modes qui ne se compensent pas
  const m0 = 549_054, L = 70;
  const c = [1e-3, 0, 2e-3, 0, 0, 0, 0, 0];
  const o = probe(m0, L, c, { flex: true, imu: true })!;
  const sM = Math.sqrt(18_500 / m0);
  const sL = 19 / L;
  const exactPitch = PSI_IMU_REF[0] * sM * sL * c[0]! + PSI_IMU_REF[1] * sM * sL * c[2]!;
  const muts: [string, number][] = [
    ['signe de la pente inversé', -exactPitch],
    ['ψ ×2', 2 * exactPitch],
    ['mode 2 omis', PSI_IMU_REF[0] * sM * sL * c[0]!],
    ['échelle de masse oubliée', PSI_IMU_REF[0] * sL * c[0]! + PSI_IMU_REF[1] * sL * c[2]!],
    ['échelle de longueur oubliée', PSI_IMU_REF[0] * sM * c[0]! + PSI_IMU_REF[1] * sM * c[2]!],
  ];
  let killed = 0;
  const det: string[] = [];
  for (const [name, val] of muts) {
    const dev = Math.abs(o.pitch - val) / Math.max(Math.abs(exactPitch), 1e-12);
    if (dev > 1e-3) killed += 1;
    det.push(`${name} : ${(dev * 100).toFixed(0)} %`);
  }
  rows.push({ label: 'Mutants de la RÉFÉRENCE (véhicule de 549 t et 70 m, deux modes excités) détectés par le critère (écart > 0,1 %)', value: `${killed} / ${muts.length} — ${det.join(' ; ')}`, tolerance: 'tous tués', margin: killed === muts.length ? 'tous' : 'survivants', verdict: killed === muts.length ? 'pass' : 'fail', reference: 'le premier essai de cette épreuve utilisait un état dont les deux modes se compensaient exactement (pente nulle) : aucun mutant ne pouvait être détecté ; état et véhicule changés' });
  return finish('imu-formule', t0, rows, []);
}

// ------------------------------------------------------------------------------------------------------------ signe de la correction
function runSign(): VerifResult {
  const t0 = performance.now();
  const rows: VerifRow[] = [];
  const kp = 3.2, kd = 2.1;
  const betaMax = 60 * (Math.PI / 180);
  const mk = () => new GravityTurnController({ kp, kd, ki: 0, useNotch: false, betaMaxDeg: 60, tKickS: 1e9, stateflowEnabled: false } as never);
  const obs = (c: Float64Array, w: [number, number, number], extra: Partial<GncObservation>) => ({ t: 1, phase: 'ascent', altM: 2000, qDynPa: 0, massKg: 1e5, cBNed: c, omegaB: Float64Array.from(w), vNed: Float64Array.from([0, 0, 0]), mach: 0.3, ...extra }) as unknown as GncObservation;
  let eMax = 0;
  for (const [e, s, w, sd] of [[0, 0.01, 0, 0], [0.02, 0.01, 0.1, 0.05], [-0.03, -0.02, -0.2, 0.1], [0.005, 0.03, 0.0, -0.08]] as const) {
    const c = mk(); c.reset();
    const out = { betaPitchRad: 0, betaYawRad: 0, throttle: 1 };
    c.compute(obs(dcmPitchError(e), [0, w, 0], { imuFlexPitchRad: s, imuFlexPitchRateRadS: sd }), out as never);
    const exp = pdLaw(kp, kd, 0, e - s, w + sd, 0, betaMax);
    const c2 = mk(); c2.reset();
    const out2 = { betaPitchRad: 0, betaYawRad: 0, throttle: 1 };
    c2.compute(obs(dcmYawError(e), [0, 0, w], { imuFlexYawRad: s, imuFlexYawRateRadS: sd }), out2 as never);
    eMax = Math.max(eMax, Math.abs(out.betaPitchRad - exp), Math.abs(out2.betaYawRad - exp));
  }
  rows.push(rowMax('Le régulateur retranche la pente modale à l\'erreur et l\'ajoute à la vitesse : sortie contre PD(e − s, ω + ṡ), 4 cas, tangage et lacet', eMax, 1e-12, 'rad', 'convention : le capteur mesure θ + s ; l\'erreur ressentie est cible − (θ + s) = e − s ; sa dérivée −(ω + ṡ)'));
  const c = mk(); c.reset();
  const o = { betaPitchRad: 0, betaYawRad: 0, throttle: 1 };
  c.compute(obs(dcmPitchError(0), [0, 0, 0], { imuFlexPitchRad: 0.01 }), o as never);
  rows.push({ label: 'Corps parfaitement aligné mais capteur voyant une pente de +0,01 rad : le régulateur réagit-il ?', value: `β = ${o.betaPitchRad.toExponential(3)} rad (= −k_p·(0 − 0,01) = ${(kp * 0.01).toExponential(3)})`, reference: 'oui : c\'est la contamination par la flexion (une pente vue comme une erreur d\'attitude) : le mécanisme qui peut déstabiliser la boucle et que le coupe-bande doit filtrer', tolerance: 'β = +k_p·s', margin: Math.abs(o.betaPitchRad - kp * 0.01) < 1e-12 ? 'exact' : 'écart', verdict: Math.abs(o.betaPitchRad - kp * 0.01) < 1e-12 ? 'pass' : 'fail' });
  return finish('imu-signe', t0, rows, []);
}

// --------------------------------------------------------------------------------------------------------------- poutre libre-libre
function runBeam(): VerifResult {
  const t0 = performance.now();
  const rows: VerifRow[] = [];
  const roots = freeFreeRoots(2);
  const slopeAt = (k: number, xi: number) => freeFreeShape(roots[k]!, xi).dy / shapeNorm(roots[k]!);
  const noseSlope = [slopeAt(0, 1), slopeAt(1, 1)];
  const tailSlope = [slopeAt(0, 0), slopeAt(1, 0)];
  const ratio1 = noseSlope[0]! / tailSlope[0]!;
  const ratio2 = noseSlope[1]! / tailSlope[1]!;
  rows.push({ label: 'Poutre uniforme libre-libre : rapport des pentes modales aux deux extrémités, mode 1 puis mode 2', value: `mode 1 : ${ratio1.toFixed(3)} (opposées) ; mode 2 : ${ratio2.toFixed(3)} (égales)`, reference: 'identité de symétrie : le mode 1 est symétrique donc ses pentes aux extrémités sont opposées ; le mode 2, antisymétrique, a des pentes égales', tolerance: '−1 et +1 à 10⁻⁶', margin: Math.abs(ratio1 + 1) < 1e-6 && Math.abs(ratio2 - 1) < 1e-6 ? 'exact' : 'écart', verdict: Math.abs(ratio1 + 1) < 1e-6 && Math.abs(ratio2 - 1) < 1e-6 ? 'pass' : 'fail' });
  const psiG = [-0.0022, 0.0045];
  const psiI = [0.002, 0.001];
  rows.push({ label: 'Constantes du noyau : pente au cardan (queue) et au capteur : rapport capteur/cardan, mode 1 puis mode 2', value: `mode 1 : ${(psiI[0]! / psiG[0]!).toFixed(2)} ; mode 2 : ${(psiI[1]! / psiG[1]!).toFixed(2)}`, reference: 'poutre uniforme, capteur à l\'extrémité opposée : −1,00 et +1,00 ; le noyau a −0,91 (signe et ordre de grandeur corrects) et +0,22 (signe correct, mais 4,5 fois trop faible pour une poutre uniforme : capteur supposé hors de l\'extrémité, position non documentée)', verdict: 'info' });
  const xs = Array.from({ length: 101 }, (_, i) => i / 100);
  const charts: VerifChart[] = [
    { title: 'Pente modale de la poutre uniforme libre-libre (normalisée) : mode 1 et mode 2', xLabel: 'x / L (depuis la queue)', yLabel: 'dY/dξ normalisée', series: [{ name: 'mode 1', x: xs, y: xs.map((x) => slopeAt(0, x)) }, { name: 'mode 2', x: xs, y: xs.map((x) => slopeAt(1, x)) }] },
  ];
  return finish('imu-poutre', t0, rows, charts);
}

// ------------------------------------------------------------------------------------------------------------------ calcul à la main
function runHand(): VerifResult {
  const t0 = performance.now();
  const s = scaleLaw(18_500, 19);
  const steps = [
    String.raw`\psi_{imu,k}=\psi_{k}^{réf}\sqrt{\frac{18\,500}{m_0}}\,\frac{19}{L}\ \Rightarrow\ \text{pour }m_0=18\,500\text{ kg},\ L=19\text{ m : }\psi_{1}=0{,}002,\ \psi_2=0{,}001`,
    String.raw`\theta_{imu}=\theta+\psi_1\eta_1+\psi_2\eta_2,\qquad e_{mesuré}=e-(\psi_1\eta_1+\psi_2\eta_2),\quad \omega_{mesuré}=\omega+\psi_1\dot\eta_1+\psi_2\dot\eta_2`,
    String.raw`\text{Exemple : }\eta_1=10^{-3}\ \Rightarrow\ s=2{,}0\times10^{-6}\ \text{rad}\ (\text{noyau : }${(probe(18_500, 19, [1e-3, 0, 0, 0, 0, 0, 0, 0], { flex: true, imu: true })!.pitch).toExponential(3)})`,
  ];
  const o = probe(18_500, 19, [1e-3, 0, 0, 0, 0, 0, 0, 0], { flex: true, imu: true })!;
  void s;
  return finish('imu-calcul-main', t0, [rowMax('Exemple à la main : η₁ = 1 mm donne s = 2×10⁻⁶ rad (véhicule de référence)', o.pitch / 2e-6 - 1, 1e-9, '(relatif)'), rowMax('Exemple à la main : η₂ = 1 mm donne s = 1×10⁻⁶ rad', probe(18_500, 19, [0, 0, 1e-3, 0, 0, 0, 0, 0], { flex: true, imu: true })!.pitch / 1e-6 - 1, 1e-9, '(relatif)'), rowMax('Exemple à la main sur un autre véhicule (74 000 kg, 38 m) : ψ₁ = 0,002·√(18 500/74 000)·(19/38) = 5×10⁻⁴, donc s = 5×10⁻⁷ rad pour η₁ = 1 mm', probe(74_000, 38, [1e-3, 0, 0, 0, 0, 0, 0, 0], { flex: true, imu: true })!.pitch / 5e-7 - 1, 1e-9, '(relatif)')], [], steps);
}

export const CAPTEUR_RUNNERS: Record<string, () => VerifResult> = {
  'imu-formule': runFormula,
  'imu-signe': runSign,
  'imu-poutre': runBeam,
  'imu-calcul-main': runHand,
};
