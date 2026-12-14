/**
 * Épreuves de la physique « forces et moments » : aérodynamique de Jorgensen (aéro-basculement), jet damping, braquage de tuyère (TVC)
 * et bilan de poussée. Le noyau est comparé à references_forces.ts (équations de NASA TR R-474, quadrature, rotations actives).
 * Ce fichier n'importe aucune valeur de verification_runs.ts (types seulement).
 */
import { DEFAULT_N1_FLAGS, G0, STATE_INDEX, type GncCommand, type GncController, type GncObservation, type PropulsionTableSpec, type ScenarioSpec, type VehicleSpec } from '@projetfusee/specs';
import { PropulsionTableModel, RocketKernel, computeAeroBodyForces, type JorgensenOut } from '@projetfusee/kernel';
import type { VerifChart, VerifResult, VerifRow } from './verification_runs.js';
import { BODY2_FIG17, FIG17A_MEASURED, gimbalDirection, jetDampingCoefficientQuadrature, jorgensenReference, jorgensenXacOldVariant, type BodyGeometry } from './references_forces.js';

const sci = (v: number, d = 3) => (Number.isFinite(v) ? v.toExponential(d) : String(v));

function rowMax(label: string, measured: number, limit: number, unit: string, reference?: string): VerifRow {
  const ok = Math.abs(measured) <= limit;
  const margin = Math.abs(measured) > 0 ? limit / Math.abs(measured) : Infinity;
  return {
    label,
    value: `${sci(measured)} ${unit}`.trim(),
    reference,
    tolerance: `≤ ${sci(limit, 1)} ${unit}`.trim(),
    margin: Number.isFinite(margin) ? `×${margin >= 100 ? margin.toExponential(1) : margin.toFixed(1)}` : '∞',
    verdict: ok ? 'pass' : 'fail',
  };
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

function finish(id: string, t0: number, rows: VerifRow[], charts: VerifChart[], steps: string[] = [], echecDocumente?: string): VerifResult {
  const pass = rows.every((r) => r.verdict !== 'fail');
  return { id, rows, charts, steps, pass, echecDocumente: pass ? undefined : echecDocumente, ms: Math.round(performance.now() - t0), csv: toCsv(charts, rows) };
}

/**
 * Lanceur d'épreuve : dimensions du fichier data/vehicles/falcon9.json (70 m × 3,7 m ; volume, centre de gravité et centroïde en plan sont
 * des HYPOTHÈSES de ce fichier). Copié ici car les épreuves doivent tourner dans le navigateur sans lire le disque.
 */
const D = 3.7;
const S_REF = (Math.PI * D * D) / 4;
function rocket(overrides: Partial<VehicleSpec['aero']> = {}): VehicleSpec {
  return {
    schemaVersion: '1.0',
    name: 'Lanceur d\'épreuve (dimensions du fichier Falcon 9)',
    status: 'hypothèse',
    mass: { m0Kg: 549_054, mDryKg: 138_054 },
    inertia: { fullBodyKgM2: [1.1e6, 1.8e8, 1.8e8], dryBodyKgM2: [3.5e5, 5.5e7, 5.5e7] },
    geometry: { lengthM: 70, diameterM: D, sRefM2: S_REF, volumeM3: 680, planformM2: 245, xCgFromNoseM: 44, xPlanformCentroidFromNoseM: 35 },
    aero: { cd0: 0.32, cdTransonicPeak: 0.24, cNaLinear: 0, cmQ: -10, cDnCrossflow: 1.15, etaFiniteCyl: 0.72, xCgToCpFixedM: 0, model: 'jorgensen', ...overrides },
    propulsion: { source: 'épreuve', tRegimeS: 1, lExitFromCgM: 25, releaseThrustFraction: 0.95 },
    pad: { towerHeightM: 65, towerGapM: 8 },
  } as VehicleSpec;
}

const GEOM: BodyGeometry = { lengthM: 70, diameterM: D, volumeM3: 680, sRefM2: S_REF, planformM2: 245, xPlanformCentroidM: 35 };

function aeroCall(v: VehicleSpec, alpha: number, phi: number, vMag: number, q: number, wy = 0, wz = 0, model: 'jorgensen' | 'constant_cd' = 'jorgensen') {
  const f = new Float64Array(3);
  const m = new Float64Array(3);
  const scratch: JorgensenOut = { cN: 0, cM: 0, xAcM: 0, armCpAheadCgM: 0 };
  const vx = vMag * Math.cos(alpha);
  const vy = vMag * Math.sin(alpha) * Math.cos(phi);
  const vz = vMag * Math.sin(alpha) * Math.sin(phi);
  const at = computeAeroBodyForces(vx, vy, vz, vMag, q, 0.3, wy, wz, v, model, false, scratch, f, m);
  return { f: [f[0]!, f[1]!, f[2]!], m: [m[0]!, m[1]!, m[2]!], alphaT: at, scratch };
}

// ---------------------------------------------------------------------------------------------- aérodynamique de Jorgensen
function runAeroJorgensen(): VerifResult {
  const t0 = performance.now();
  const rows: VerifRow[] = [];
  const v = rocket();
  const q = 20_000;
  const V = 300;
  const XM = 44;
  let maxN = 0;
  let maxM = 0;
  let maxAx = 0;
  let maxDir = 0;
  let worstAlpha = 0;
  let nClamped = 0;
  let maxMBack = 0;
  let backAlpha = 0;
  let refMaxBack = 0;
  const cmRef = (x: number) => Math.abs(x);
  let maxMClamped = 0;
  let clampAlpha = 0;
  let clampMin = 0;
  const al: number[] = [];
  const cnK: number[] = [];
  const cnR: number[] = [];
  const cmK: number[] = [];
  const cmR: number[] = [];
  for (let deg = 0; deg <= 180; deg += 2.5) {
    for (const phiDeg of [0, 37, 90, 200]) {
      const alpha = (deg * Math.PI) / 180;
      const phi = (phiDeg * Math.PI) / 180;
      const r = aeroCall(v, alpha, phi, V, q);
      const ref = jorgensenReference(alpha, GEOM, v.aero.etaFiniteCyl * v.aero.cDnCrossflow, XM);
      const fN = Math.hypot(r.f[1]!, r.f[2]!);
      const cnKernel = fN / (q * S_REF);
      const mMag = Math.hypot(r.m[1]!, r.m[2]!);
      const cmKernel = mMag / (q * S_REF * D);
      const dN = Math.abs(cnKernel - Math.abs(ref.cN));
      // plan de tangage (azimut 90°) : comparaison AVEC signe (M_y > 0 = nez vers le haut = C_m > 0) ; autres plans : en norme
      const dM = phiDeg === 90 ? Math.abs(r.m[1]! / (q * S_REF * D) - ref.cM) : Math.abs(cmKernel - Math.abs(ref.cM));
      maxN = Math.max(maxN, dN);
      const backward = deg > 90;
      const clamped = Math.abs(r.scratch.xAcM - 0.05 * GEOM.lengthM) < 1e-9 || Math.abs(r.scratch.xAcM - 0.95 * GEOM.lengthM) < 1e-9;
      if (clamped) {
        nClamped += 1;
        if (dM > maxMClamped) {
          maxMClamped = dM;
          clampAlpha = deg;
        }
        if (clampMin === 0 || deg < clampMin) clampMin = deg;
      } else if (backward) {
        if (dM > maxMBack) {
          maxMBack = dM;
          backAlpha = deg;
        }
        if (cmRef(ref.cM) > refMaxBack) refMaxBack = cmRef(ref.cM);
      } else if (dM > maxM) {
        maxM = dM;
        worstAlpha = deg;
      }
      // direction : la force normale s'oppose à la vitesse transversale
      const vcy = Math.sin(alpha) * Math.cos(phi);
      const vcz = Math.sin(alpha) * Math.sin(phi);
      if (Math.hypot(vcy, vcz) > 1e-9 && fN > 1e-9) {
        const cosAng = (r.f[1]! * vcy + r.f[2]! * vcz) / (fN * Math.hypot(vcy, vcz));
        maxDir = Math.max(maxDir, Math.abs(cosAng + 1));
      }
      // axiale : −q S Cd cos α |cos α| (équations 2.18 et 2.19 : Cd·cos²α, signe de cos α)
      const cd = v.aero.cd0;
      maxAx = Math.max(maxAx, Math.abs(r.f[0]! - -q * S_REF * cd * Math.cos(alpha) * Math.abs(Math.cos(alpha))) / (q * S_REF));
      if (phiDeg === 90) {
        al.push(deg);
        cnK.push(cnKernel);
        cnR.push(Math.abs(ref.cN));
        cmK.push(r.m[1]! / (q * S_REF * D));
        cmR.push(ref.cM);
      }
    }
  }
  rows.push({ label: 'Lanceur de 70 m × 3,7 m (dimensions du fichier Falcon 9 ; volume, CG et centroïde sont des hypothèses), 73 incidences de 0° à 180° × 4 azimuts', value: `C_dn·η = ${(v.aero.etaFiniteCyl * v.aero.cDnCrossflow).toFixed(3)}, centre de moments x_m = ${XM} m du nez`, reference: 'équations (2.12) à (2.14) de NASA TR R-474, page 10 (page 20 du PDF)', verdict: 'info' });
  rows.push(rowMax('Coefficient de force normale : noyau contre l\'équation (2.12), écart absolu maximal', maxN, 1e-12, '', 'C_N = sin 2α\' cos(α\'/2) + η C_dn (A_p/A_r) sin² α\''));
  rows.push(rowMax('Coefficient de moment, 0° ≤ α ≤ 90° : noyau contre l\'équation (2.13), écart absolu maximal', maxM, 1e-9, '', `pire incidence ${worstAlpha}° ; le noyau déduit le bras du centre de poussée x_CG − x_ac de C_m/C_N, puis borne x_ac à [5 %, 95 %] de la longueur`));
  rows.push(rowMax('Coefficient de moment, 90° < α ≤ 180° : noyau contre l\'équation (2.14) du rapport, écart absolu maximal', maxMBack, 1e-9, '', `pire incidence ${backAlpha}° ; éq. 2.14 : coefficient potentiel (V − A_b·x_m), centre de poussée potentiel au culot (défaut corrigé le 12/12/2026, fiche 47)`));
  rows.push({
    label: 'Zone où ce bridage s\'active (le bras est alors faux par rapport à l\'équation du rapport)',
    value: `${nClamped} cas sur ${73 * 4}, à partir de α = ${clampMin}° ; écart maximal de C_m = ${sci(maxMClamped)} (à ${clampAlpha}°)`,
    reference: 'près de α = 180° (vol culot en avant), C_N → 0 alors que C_m reste fini : le bras C_m/C_N diverge et le noyau le borne. Écart de l\'ordre de 0,1 % du C_m maximal (≈ 47), donc sans effet pratique ; mais c\'est une borne non physique',
    verdict: 'info',
  });
  rows.push(rowMax('Force axiale : noyau contre C_d·cos²α (équations 2.18 et 2.19), écart absolu maximal', maxAx, 1e-12, ''));
  rows.push(rowMax('Direction de la force normale : opposée à la vitesse transversale (1 + cos de l\'angle)', maxDir, 1e-12, ''));
  addAnalyticLimits(rows, v);
  const charts: VerifChart[] = [
    { title: 'Coefficient de force normale C_N selon l\'incidence (plan de tangage, azimut 90°)', xLabel: 'incidence α [°]', yLabel: 'C_N', series: [{ name: 'noyau', x: al, y: cnK }, { name: 'TR R-474 éq. 2.12', x: al, y: cnR, dashed: true }] },
    { title: 'Coefficient de moment C_m selon l\'incidence (plan de tangage, azimut 90°)', xLabel: 'incidence α [°]', yLabel: 'C_m', series: [{ name: 'noyau', x: al, y: cmK }, { name: 'TR R-474 éq. 2.13-2.14', x: al, y: cmR, dashed: true }] },
  ];
  return finish('fm-aero-jorgensen', t0, rows, charts);
}

/** Cas limites analytiques de la théorie de Munk-Jorgensen, mesurés sur le noyau (insérés dans la liste de lignes de l'épreuve). */
function addAnalyticLimits(rows: VerifRow[], v: VehicleSpec): void {
  const q = 20_000;
  const V = 300;
  // Pente à l'origine : le terme potentiel sin 2α cos(α/2) vaut 2α quand α → 0 ; le terme visqueux est en α²
  const a = 1e-7;
  const r = aeroCall(v, a, Math.PI / 2, V, q);
  const slope = Math.hypot(r.f[1]!, r.f[2]!) / (q * S_REF) / a;
  rows.push(rowMax('Pente de C_N à l\'origine (α = 10⁻⁷ rad) contre 2 (corps élancé, théorie de Munk)', slope - 2, 1e-4, '', 'C_N ≈ 2α + η·C_dn·(A_p/A_r)·α² : le terme visqueux ajoute 18,9×α = 1,9×10⁻⁶ ici'));
  // Moment destabilisant : centre de poussée AVANT le centre de gravité pour ce corps (V < A_b·ℓ) à incidence modérée
  const r10 = aeroCall(v, (10 * Math.PI) / 180, Math.PI / 2, V, q);
  const noseUp = r10.m[1]! > 0;
  rows.push({ label: 'Moment à 10° d\'incidence : déstabilisant (nez vers le haut, centre de poussée en avant du centre de gravité)', value: noseUp ? 'M_y > 0 (déstabilisant)' : 'M_y < 0 (stabilisant)', reference: 'corps nu sans ailerons : instabilité de Munk, attendue', tolerance: 'signe attendu : M_y > 0', margin: noseUp ? 'signe correct' : 'signe inverse', verdict: noseUp ? 'pass' : 'fail' });
  // Cylindre pur : centre de poussée potentiel au nez (volume = A_b·ℓ) → ℓ = x_m ; le noyau borne le bras à 95 % de la longueur de x_CG−x_ac
  const cylVeh = { ...v, geometry: { ...v.geometry, volumeM3: v.geometry.sRefM2 * v.geometry.lengthM }, aero: { ...v.aero, etaFiniteCyl: 0 } } as VehicleSpec;
  const rc = aeroCall(cylVeh, (10 * Math.PI) / 180, Math.PI / 2, V, q);
  const fz = rc.f[2]!;
  const arm = fz !== 0 ? -rc.m[1]! / fz : NaN; // bras effectif du noyau (centre de poussée devant le CG)
  rows.push({
    label: 'Cylindre pur (V = A_b·ℓ, sans terme visqueux) : centre de poussée de Munk exactement au nez ; bras effectif du noyau',
    value: `${arm.toFixed(3)} m contre ${(44).toFixed(3)} m (nez à 44 m du CG)`,
    reference: `le noyau borne x_ac à ≥ 5 % de la longueur (3,5 m du nez) : le bras est réduit de ${((44 - arm) / 44 * 100).toFixed(1)} % pour ce cas limite seulement`,
    verdict: 'info',
  });
}

// ----------------------------------------------------------------------- méthode robuste : statique et données expérimentales
function bodyVehicle(g: BodyGeometry, xCg: number, etaCdn: number): VehicleSpec {
  return {
    ...rocket(),
    geometry: { lengthM: g.lengthM, diameterM: g.diameterM, sRefM2: g.sRefM2, volumeM3: g.volumeM3, planformM2: g.planformM2, xCgFromNoseM: xCg, xPlanformCentroidFromNoseM: g.xPlanformCentroidM },
    aero: { ...rocket().aero, etaFiniteCyl: etaCdn, cDnCrossflow: 1 },
  } as VehicleSpec;
}

function runAeroRobust(): VerifResult {
  const t0 = performance.now();
  const rows: VerifRow[] = [];
  const charts: VerifChart[] = [];
  // (1) STATIQUE : transport d'un moment. Pour une même distribution de pression, le moment autour d'un point décalé de δ vers le nez vaut
  // M'_y = M_y + δ·F_z et M'_z = M_z − δ·F_y. La force ne dépend pas du centre de moments. Aucun livre, aucune convention : de la statique.
  const geoms: [string, BodyGeometry, number][] = [
    ['lanceur de 70 m (fichier Falcon 9)', GEOM, 1.15 * 0.72],
    ['corps 2 de la figure 17 du rapport (cône + cylindre, ℓ/d = 9)', BODY2_FIG17, 1.0],
  ];
  let worstTransfer = 0;
  let worstAt = '';
  let nTests = 0;
  let nSkipped = 0;
  for (const [name, g, ec] of geoms) {
    const xCgs = [0.3, 0.45, 0.6, 0.75].map((f) => f * g.lengthM);
    for (let deg = 5; deg <= 175; deg += 5) {
      for (const phiDeg of [0, 55, 90, 250]) {
        const alpha = (deg * Math.PI) / 180;
        const phi = (phiDeg * Math.PI) / 180;
        const res = xCgs.map((x) => aeroCall(bodyVehicle(g, x, ec), alpha, phi, 300, 20_000));
        if (res.some((r) => Math.abs(r.scratch.xAcM - 0.05 * g.lengthM) < 1e-9 || Math.abs(r.scratch.xAcM - 0.95 * g.lengthM) < 1e-9)) {
          nSkipped += 1; // bras borné par le noyau (bridage [5 %, 95 %]) : le transport est alors volontairement rompu ; cas compté à part
          continue;
        }
        const ref = res[0]!;
        const scale = 20_000 * g.sRefM2 * g.diameterM;
        for (let i = 1; i < xCgs.length; i += 1) {
          const dlt = xCgs[0]! - xCgs[i]!; // x_CG se mesure depuis le nez : un x_CG plus grand est plus près du culot, donc δ (vers le nez) = x_CG,réf − x_CG
          const my = ref.m[1]! + dlt * ref.f[2]!;
          const mz = ref.m[2]! - dlt * ref.f[1]!;
          const e = Math.hypot(res[i]!.m[1]! - my, res[i]!.m[2]! - mz) / scale;
          const ef = Math.hypot(res[i]!.f[1]! - ref.f[1]!, res[i]!.f[2]! - ref.f[2]!) / (20_000 * g.sRefM2);
          const w = Math.max(e, ef);
          nTests += 1;
          if (w > worstTransfer) {
            worstTransfer = w;
            worstAt = `${name}, α = ${deg}°`;
          }
        }
      }
    }
  }
  rows.push({ label: 'Méthode 1 — statique (transport d\'un moment) : M\'_y = M_y + δ·F_z, M\'_z = M_z − δ·F_y, force inchangée', value: `${nTests} comparaisons : 2 corps × 34 incidences de 5° à 175° × 4 azimuts × 3 déplacements du centre de moments`, reference: 'une identité de statique, valable pour toute distribution de pression : indépendante du rapport et de ses conventions. Le noyau d\'avant la correction la violait pour α > 90° (centre de poussée dépendant du centre de moments, jusqu\'à 108 % de la longueur du corps)', verdict: 'info' });
  rows.push(rowMax('Transport d\'un moment : écart relatif maximal du noyau', worstTransfer, 1e-9, '', `pire cas : ${worstAt} ; ${nSkipped} cas où le noyau borne le bras du centre de poussée à [5 %, 95 %] de la longueur sont exclus`));
  // (2) centre de poussée /ℓ en fonction de l'incidence : indépendance vis-à-vis du centre de moments, noyau corrigé et ancienne variante
  const g = BODY2_FIG17;
  const degs: number[] = [];
  const xacNew: number[] = [];
  const xacOld45: number[] = [];
  const xacOld65: number[] = [];
  let spread = 0;
  for (let deg = 10; deg <= 175; deg += 5) {
    const alpha = (deg * Math.PI) / 180;
    const xs = [0.4, 0.5, 0.65, 0.72].map((f) => aeroCall(bodyVehicle(g, f * g.lengthM, 1.0), alpha, Math.PI / 2, 300, 20_000).scratch.xAcM / g.lengthM);
    spread = Math.max(spread, Math.max(...xs) - Math.min(...xs));
    degs.push(deg);
    xacNew.push(xs[1]!);
    xacOld45.push(jorgensenXacOldVariant(alpha, g, 1.0, 0.5 * g.lengthM) / g.lengthM);
    xacOld65.push(jorgensenXacOldVariant(alpha, g, 1.0, 0.72 * g.lengthM) / g.lengthM);
  }
  rows.push(rowMax('Position du centre de poussée x_ac/ℓ du noyau : étendue de ses valeurs pour 4 centres de moments différents (10° à 175°)', spread, 1e-9, '', 'un centre de poussée est une propriété de l\'écoulement, pas du point où l\'on mesure le moment'));
  // (3) comparaison à l'expérience : figure 17(a) du rapport, corps 2
  let worstExp = 0;
  const expDeg: number[] = [];
  const expVal: number[] = [];
  for (const pt of FIG17A_MEASURED) {
    const alpha = (pt.alphaDeg * Math.PI) / 180;
    const k = aeroCall(bodyVehicle(g, g.xCgM, 1.0), alpha, Math.PI / 2, 300, 20_000).scratch.xAcM / g.lengthM;
    worstExp = Math.max(worstExp, Math.abs(k - pt.xacOverL));
    expDeg.push(pt.alphaDeg);
    expVal.push(pt.xacOverL);
  }
  rows.push(rowMax('Méthode 2 — expérience : x_ac/ℓ du noyau contre la mesure (figure 17(a) du rapport, M = 2,9, réf. 63), 5 incidences de 60° à 170°', worstExp, 0.06, '', 'valeurs lues à l\'œil sur la figure (±0,03) ; η·C_dn = 1,0 supposé (M = 2,9 : les valeurs admises du rapport n\'ont pas été confrontées) ; tolérance 0,06 = lecture + dispersion des corps 1 à 3'));
  const k175 = aeroCall(bodyVehicle(g, g.xCgM, 1.0), (175 * Math.PI) / 180, Math.PI / 2, 300, 20_000).scratch.xAcM / g.lengthM;
  rows.push({ label: 'Même comparaison à 175° (dans la chute brutale de la courbe mesurée)', value: `noyau ${k175.toFixed(3)} contre ≈ 0,80 mesuré`, reference: 'la courbe mesurée plonge de 0,68 à 0,88 entre 160° et 180° : l\'écart de 0,08 à 175° n\'est pas jugé (lecture trop incertaine dans une zone si raide)', verdict: 'info' });
  charts.push({
    title: 'Centre de poussée x_ac/ℓ selon l\'incidence (corps 2 de la figure 17(a) du rapport)',
    xLabel: 'incidence α [°]',
    yLabel: 'x_ac / ℓ (depuis le nez)',
    series: [
      { name: 'noyau corrigé (indépendant du centre de moments)', x: degs, y: xacNew },
      { name: 'mesure (figure 17(a), lue à l\'œil)', x: expDeg, y: expVal, markers: true },
      { name: 'ancienne variante, x_m = 0,5 ℓ', x: degs, y: xacOld45, dashed: true },
      { name: 'ancienne variante, x_m = 0,72 ℓ', x: degs, y: xacOld65, dashed: true },
    ],
    note: 'L\'ancienne variante dépend du point où l\'on mesure le moment et sort du corps (x_ac > ℓ) : impossible physiquement.',
  });
  return finish('fm-aero-robuste', t0, rows, charts);
}

// ---------------------------------------------------------------------------------- amortissement aérodynamique, traînée
function runAeroDamping(): VerifResult {
  const t0 = performance.now();
  const rows: VerifRow[] = [];
  const v = rocket();
  const q = 15_000;
  const V = 250;
  const wy = 0.04;
  const wz = -0.03;
  // Incidence nulle : aucune force normale, seul l'amortissement agit : M = q·S·X·(X/2V)·C_mq·ω
  const r0 = aeroCall(v, 0, 0, V, q, wy, wz);
  const damp = q * S_REF * D * ((D / (2 * V)) * v.aero.cmQ);
  rows.push(rowMax('Moment d\'amortissement en tangage : noyau contre q·S·X·(X/2V)·C_mq·ω_y', r0.m[1]! - damp * wy, 1e-9, 'N·m', `valeur attendue ${(damp * wy).toExponential(4)} N·m`));
  rows.push(rowMax('Moment d\'amortissement en lacet : noyau contre q·S·X·(X/2V)·C_mq·ω_z', r0.m[2]! - damp * wz, 1e-9, 'N·m'));
  rows.push(rowMax('Moment de roulis aérodynamique d\'un corps de révolution', r0.m[0]!, 1e-12, 'N·m', 'attendu : nul'));
  rows.push({ label: 'Signe de l\'amortissement', value: `C_mq = ${v.aero.cmQ} (négatif)`, reference: 'un C_mq négatif oppose le moment à la vitesse de rotation : stabilisant', tolerance: 'M_y·ω_y < 0', margin: r0.m[1]! * wy < 0 ? 'signe correct' : 'signe inverse', verdict: r0.m[1]! * wy < 0 ? 'pass' : 'fail' });
  // Traînée à coefficient constant : exactement q S C_d opposée à la vitesse (c'est ce que les cas NASA 9 et 10 exercent déjà)
  const vC = rocket({ model: 'constant_cd' });
  const rd = aeroCall(vC, 0.3, 0.8, V, q, 0, 0, 'constant_cd');
  const dragMag = q * S_REF * vC.aero.cd0;
  const vv = [Math.cos(0.3), Math.sin(0.3) * Math.cos(0.8), Math.sin(0.3) * Math.sin(0.8)];
  const err = Math.hypot(rd.f[0]! + dragMag * vv[0]!, rd.f[1]! + dragMag * vv[1]!, rd.f[2]! + dragMag * vv[2]!) / dragMag;
  rows.push(rowMax('Traînée à C_d constant : noyau contre −q·S·C_d·v/|v|, écart relatif', err, 1e-12, '(relatif)', 'même formule que les cas NASA 9 et 10 de la page Terre'));
  rows.push(rowMax('Traînée à C_d constant : moment nul (pas de moment sans excentricité)', Math.hypot(rd.m[0]!, rd.m[1]!, rd.m[2]!), 1e-12, 'N·m'));
  return finish('fm-aero-amortissement', t0, rows, []);
}

// ----------------------------------------------------------------------------------------- bancs cinétiques (jet damping, TVC)
class FixedGimbal implements GncController {
  readonly name = 'braquage fixe';
  constructor(
    private readonly bp: number,
    private readonly by: number,
    private readonly thr = 1,
  ) {}
  reset(): void {}
  compute(_o: GncObservation, out: GncCommand): void {
    out.betaPitchRad = this.bp;
    out.betaYawRad = this.by;
    out.throttle = this.thr;
  }
}

const THRUST = 200_000;
const MDOT = 70;
const R_EXIT = 0.45;
const L_EXIT = 7;
function benchVehicle(): VehicleSpec {
  return {
    schemaVersion: '1.0',
    name: 'Banc de poussée',
    status: 'hypothèse',
    mass: { m0Kg: 10_000, mDryKg: 2_000 },
    inertia: { fullBodyKgM2: [3000, 150_000, 150_000], dryBodyKgM2: [1000, 40_000, 40_000] },
    geometry: { lengthM: 30, diameterM: 2, sRefM2: Math.PI, volumeM3: 80, planformM2: 60, xCgFromNoseM: 15, xPlanformCentroidFromNoseM: 14 },
    aero: { cd0: 0.3, cdTransonicPeak: 0, cNaLinear: 0, cmQ: 0, cDnCrossflow: 1.15, etaFiniteCyl: 0.72, xCgToCpFixedM: 0, model: 'constant_cd' },
    propulsion: { source: 'banc', tRegimeS: 1, lExitFromCgM: L_EXIT, releaseThrustFraction: 0.9 },
    pad: { towerHeightM: 20, towerGapM: 4 },
  } as VehicleSpec;
}
const benchTable: PropulsionTableSpec = {
  schemaVersion: '1.0',
  origin: 'banc',
  steadyState: { tRegimeS: 1, pcSsPa: 1e7, thrustSlSsN: THRUST, thrustVacSsN: THRUST, mdotSsKgS: MDOT, areaExitM2: 0.5, rExitM: R_EXIT, pSlPa: 101_325, tRelease90PctS: 1 },
  startupTable: { dtS: 1, tS: [0, 1], pcPa: [1e7, 1e7], thrustSlN: [THRUST, THRUST], mdotKgS: [MDOT, MDOT], xSepM: [0, 0], sideLoadN: [0, 0] },
};
function benchScenario(jetDamping: boolean, w0: [number, number, number]): ScenarioSpec {
  return {
    id: 'BANC',
    title: 'banc',
    initial: { latDeg: 10, lonDeg: 0, altM: 400_000, azimuthDeg: 90, pitchDeg: 60, vNed0: [0, 0, 0], omegaB0: w0 },
    flags: { ...DEFAULT_N1_FLAGS, atmosphere: false, jetDamping, transonicDragBump: false, earthJ2: false, earthRotation: false, cgCpMigration: false, aeroModel: 'constant_cd' as const },
    propulsionMode: 'steady_only',
    dtInternalS: 0.0005,
    prngSeed: 1,
  };
}

/** Accélération angulaire instantanée à t = 0 : différence avant sur dt et dt/2, extrapolée (Richardson 2f(dt/2) − f(dt) : l'erreur d'une différence avant est en dt). */
const W_SPIN: [number, number, number] = [0.2, 0.08, -0.05];
function angularAccel(ctrl: GncController, jetDamping: boolean, w0: [number, number, number] = W_SPIN, dt = 0.002): { wdot: number[]; mass: number; w0: number[] } {
  const fwd = (h: number) => {
    const k = new RocketKernel();
    const v0 = k.reset(benchVehicle(), benchScenario(jetDamping, w0), ctrl, benchTable);
    const a0 = [v0.state[STATE_INDEX.OMEGA_X]!, v0.state[STATE_INDEX.OMEGA_Y]!, v0.state[STATE_INDEX.OMEGA_Z]!];
    const m0 = v0.state[STATE_INDEX.MASS]!; // lu AVANT le pas : la vue d'état est vivante
    const v1 = k.step_frame(h);
    return { m: m0, a0, d: [v1.state[STATE_INDEX.OMEGA_X]!, v1.state[STATE_INDEX.OMEGA_Y]!, v1.state[STATE_INDEX.OMEGA_Z]!].map((x, i) => (x - a0[i]!) / h) };
  };
  const f1 = fwd(dt);
  const f2 = fwd(dt / 2);
  return { wdot: f1.d.map((x, i) => 2 * f2.d[i]! - x), mass: f1.m, w0: f1.a0 };
}

function runJetDamping(): VerifResult {
  const t0 = performance.now();
  const rows: VerifRow[] = [];
  const on = angularAccel(new FixedGimbal(0, 0), true);
  const off = angularAccel(new FixedGimbal(0, 0), false);
  // Inertie à la masse du début de pas (interpolation linéaire du noyau, hypothèse documentée)
  const frac = (on.mass - 2000) / (10_000 - 2000);
  const iy = 40_000 + frac * (150_000 - 40_000);
  const iz = iy;
  const dIdt = -(MDOT / 8000) * (150_000 - 40_000);
  const cQuad = jetDampingCoefficientQuadrature(L_EXIT, R_EXIT);
  const cExact = L_EXIT * L_EXIT + (R_EXIT * R_EXIT) / 4;
  rows.push({ label: `Banc : ṁ = ${MDOT} kg/s, plan de sortie à ${L_EXIT} m du centre de gravité, rayon ${R_EXIT} m, ω₀ = (0,2 ; 0,08 ; −0,05) rad/s`, value: `I_y = I_z = ${iy.toFixed(0)} kg·m² (interpolé), dI/dt = ${dIdt.toFixed(0)} kg·m²/s`, reference: 'référence : bilan de moment cinétique du gaz éjecté, calculé par quadrature sur le disque de sortie', verdict: 'info' });
  rows.push(rowMax('Coefficient ⟨l² + z²⟩ sur le disque de sortie : quadrature contre l² + R²/4', cQuad - cExact, 1e-6, 'm²', 'la moyenne de z² sur un disque uniforme de rayon R vaut R²/4 : justifie le terme 0,25·R² du noyau'));
  // Pitch / yaw : I ω̇ = −(İ + ṁ C) ω
  const coeff = -(dIdt + MDOT * cExact);
  const expY = (coeff * on.w0[1]!) / iy;
  const expZ = (coeff * on.w0[2]!) / iz;
  const dY = (on.wdot[1]! - off.wdot[1]!) - expY;
  const dZ = (on.wdot[2]! - off.wdot[2]!) - expZ;
  rows.push(rowMax('Accélération angulaire en tangage due au jet damping (ON − OFF) : noyau contre −(İ + ṁ·C)·ω_y / I_y', dY, 1e-8, 'rad/s²', `attendu ${expY.toExponential(4)} rad/s²`));
  rows.push(rowMax('Même chose en lacet', dZ, 1e-8, 'rad/s²', `attendu ${expZ.toExponential(4)} rad/s²`));
  rows.push(rowMax('Roulis : aucun jet damping (ON − OFF)', on.wdot[0]! - off.wdot[0]!, 1e-9, 'rad/s²', 'attendu nul pour un jet axisymétrique centré (van der Ha & Janssens, 2005, cités par le noyau, non ouverts)'));
  // Interrupteur OFF : un corps qui tourne sans couple n'accélère que par le couplage gyroscopique (I_z − I_x)·ω_z·ω_x / I_y
  const ixNow = 1000 + frac * 2000; // I_x : 1000 (sec) à 3000 (plein)
  const gyroY = ((iz - ixNow) * on.w0[2]! * on.w0[0]!) / iy;
  const gyroZ = ((ixNow - iy) * on.w0[0]! * on.w0[1]!) / iz;
  rows.push(rowMax('Interrupteur OFF : accélération angulaire en tangage contre le seul couplage gyroscopique (I_z − I_x)ω_zω_x / I_y', off.wdot[1]! - gyroY, 1e-8, 'rad/s²', `attendu ${gyroY.toExponential(4)} rad/s² : teste aussi la dynamique d'Euler de la page 6-DOF`));
  rows.push(rowMax('Même chose en lacet : (I_x − I_y)ω_xω_y / I_z', off.wdot[2]! - gyroZ, 1e-8, 'rad/s²', `attendu ${gyroZ.toExponential(4)} rad/s²`));
  const signOk = on.wdot[1]! * on.w0[1]! < off.wdot[1]! * on.w0[1]! || Math.abs(expY) < 1e-12;
  rows.push({ label: 'Effet net du jet damping sur la rotation', value: `ω̇_y ON = ${on.wdot[1]!.toExponential(3)} ; OFF = ${off.wdot[1]!.toExponential(3)} rad/s²`, reference: `l'amortissement par éjection (−ṁ·C = ${(-MDOT * cExact).toFixed(0)} kg·m²/s) l'emporte sur l'effet de l'inertie qui diminue (${(-dIdt).toFixed(0)} kg·m²/s) : ${coeff < 0 ? 'amortissement net' : 'amplification nette'}`, tolerance: 'signe de −(İ + ṁC)', margin: signOk ? 'cohérent' : 'incohérent', verdict: signOk ? 'pass' : 'fail' });
  return finish('fm-jet-damping', t0, rows, []);
}

function runTvc(): VerifResult {
  const t0 = performance.now();
  const rows: VerifRow[] = [];
  let maxMom = 0;
  let maxAcc = 0;
  const betas: [number, number][] = [[0.02, 0], [0, 0.03], [0.04, -0.02], [-0.05, 0.05], [0.08, 0.08]];
  const bx: number[] = [];
  const err: number[] = [];
  for (const [bp, by] of betas) {
    const a = angularAccel(new FixedGimbal(bp, by), false, [0, 0, 0]);
    const frac = (a.mass - 2000) / 8000;
    const iy = 40_000 + frac * 110_000;
    const iz = iy;
    const d = gimbalDirection(bp, by);
    const f: [number, number, number] = [THRUST * d[0], THRUST * d[1], THRUST * d[2]];
    // couple = r × F avec r = (−l, 0, 0) du centre de gravité au plan de sortie : M = (0, l·F_z, −l·F_y)
    const my = L_EXIT * f[2];
    const mz = -L_EXIT * f[1];
    const expY = my / iy;
    const expZ = mz / iz;
    const e = Math.hypot(a.wdot[1]! - expY, a.wdot[2]! - expZ);
    maxAcc = Math.max(maxAcc, e / Math.hypot(expY, expZ));
    maxMom = Math.max(maxMom, Math.abs(Math.hypot(d[0], d[1], d[2]) - 1));
    bx.push(Math.hypot(bp, by) * 57.2958);
    err.push(Math.max(e / Math.hypot(expY, expZ), 1e-16));
  }
  rows.push({ label: 'Banc : poussée 200 kN, plan de sortie à 7 m du centre de gravité, cinq braquages (tangage et lacet) jusqu\'à 11°', value: 'accélération angulaire à t = 0 (différences avant extrapolées), vitesses de rotation nulles, jet damping désactivé', reference: 'référence : direction R_y(β_p)·R_z(β_y)·x̂ et couple r × F écrits à part (rotations actives)', verdict: 'info' });
  rows.push(rowMax('Direction de la poussée : norme du vecteur unitaire (identité cos²β_p cos²β_y + sin²β_y + sin²β_p cos²β_y = 1)', maxMom, 1e-15, ''));
  rows.push(rowMax('Accélération angulaire due au braquage : noyau contre (r × F)/I, écart relatif maximal sur 5 braquages', maxAcc, 1e-4, '(relatif)', 'la masse et l\'inertie changent de 1×10⁻⁵ sur 2 ms : tolérance 1×10⁻⁴'));
  // Signe : un braquage de tangage positif crée un moment de tangage négatif (nez vers le bas) pour une tuyère en arrière du CG
  const a = angularAccel(new FixedGimbal(0.05, 0), false, [0, 0, 0]);
  rows.push({ label: 'Signe : braquage de tangage positif β_p > 0', value: `ω̇_y = ${a.wdot[1]!.toExponential(3)} rad/s²`, reference: 'la poussée est déviée vers −z (vers le haut) au plan de sortie, en arrière du centre de gravité : elle fait piquer le nez (M_y < 0)', tolerance: 'ω̇_y < 0', margin: a.wdot[1]! < 0 ? 'signe correct' : 'signe inverse', verdict: a.wdot[1]! < 0 ? 'pass' : 'fail' });
  const charts: VerifChart[] = [{ title: 'Accélération angulaire : écart relatif du noyau à r × F / I selon le braquage', xLabel: 'braquage total [°]', yLabel: 'écart relatif', yLog: true, series: [{ name: 'noyau', x: bx, y: err, markers: true }] }];
  return finish('fm-tvc-poussee', t0, rows, charts);
}

// ------------------------------------------------------------------------------------------------------- bilan de poussée
function runThrustBalance(): VerifResult {
  const t0 = performance.now();
  const rows: VerifRow[] = [];
  // Identités du moteur : F = F_vac − p·A_e ; Isp = F/(ṁ g₀) ; mêmes chiffres que le fichier data/vehicles/falcon9.json
  const FSL = 7_605_000;
  const FVAC = 8_226_000;
  const MD = 2697;
  const AE = 6.13;
  const PSL = 101_325;
  const ispVac = FVAC / (MD * G0);
  const ispSl = FSL / (MD * G0);
  const aFromDiff = (FVAC - FSL) / PSL;
  rows.push({ label: 'Falcon 9 (fichier data/vehicles/falcon9.json) : 9 × Merlin 1D', value: `F_sol = 7 605 kN, F_vide = 8 226 kN, ṁ = 2 697 kg/s, A_e = 6,13 m²`, reference: 'chiffres « officiels » et « estimation publique » du fichier (spacex.com, non rouvert par cette vérification)', verdict: 'info' });
  rows.push(rowMax('Cohérence interne : (F_vide − F_sol)/p_sol contre A_e du fichier, écart relatif', aFromDiff / AE - 1, 1e-3, '(relatif)', `A_e déduite ${aFromDiff.toFixed(4)} m² contre 6,13 m²`));
  rows.push(rowMax('Isp du vide F_vide/(ṁ·g₀) contre 311 s (valeur du fichier), écart relatif', ispVac / 311 - 1, 2e-3, '(relatif)', `${ispVac.toFixed(2)} s`));
  // Constat : l'Isp au sol déduite diffère de la valeur citée (282 s)
  const gap = ispSl / 282 - 1;
  rows.push({ label: 'Isp au niveau de la mer F_sol/(ṁ·g₀) contre 282 s (valeur citée par le fichier)', value: `${ispSl.toFixed(2)} s contre 282 s, soit ${(gap * 100).toFixed(1)} %`, reference: 'les quatre nombres (F_sol, F_vide, Isp sol, Isp vide) ne sont pas mutuellement cohérents : avec F_vide/F_sol = 1,082 et une Isp du vide de 311 s, l\'Isp au sol vaut 287,5 s. Le noyau tient F_sol, F_vide et ṁ (donc 287,5 s) ; l\'Isp sol de 282 s n\'est pas utilisée', verdict: 'info' });
  // Noyau : poussée = F_vide − p·A_e à plusieurs pressions
  const table: PropulsionTableSpec = {
    schemaVersion: '1.0',
    origin: 'épreuve',
    steadyState: { tRegimeS: 1, pcSsPa: 1e7, thrustSlSsN: FSL, thrustVacSsN: FVAC, mdotSsKgS: MD, areaExitM2: AE, rExitM: 0.4, pSlPa: PSL, tRelease90PctS: 1 },
    startupTable: { dtS: 1, tS: [0, 1], pcPa: [1e7, 1e7], thrustSlN: [FSL, FSL], mdotKgS: [MD, MD], xSepM: [0, 0], sideLoadN: [0, 0] },
  };
  const ps = [0, 1000, 20_000, 50_000, 101_325];
  let worst = 0;
  const thr: number[] = [];
  const out = { thrustN: 0, mdotKgS: 0, xSepM: 0, sideLoadN: 0 };
  for (const p of ps) {
    propEvaluate(table, p, out);
    worst = Math.max(worst, Math.abs(out.thrustN - (FVAC - p * AE)) / FVAC);
    thr.push(out.thrustN / 1000);
  }
  rows.push(rowMax('Poussée du noyau (régime établi) contre F_vide − p·A_e, écart relatif maximal sur 5 pressions', worst, 1e-12, '(relatif)', 'F = ṁ·v_e + (p_e − p_a)·A_e'));
  const charts: VerifChart[] = [{ title: 'Poussée selon la pression ambiante (régime établi)', xLabel: 'p ambiante [kPa]', yLabel: 'poussée [kN]', series: [{ name: 'noyau', x: ps.map((p) => p / 1000), y: thr, markers: true }] }];
  return finish('fm-poussee-bilan', t0, rows, charts);
}

function propEvaluate(table: PropulsionTableSpec, p: number, out: { thrustN: number; mdotKgS: number; xSepM: number; sideLoadN: number }): void {
  new PropulsionTableModel(table).evaluate(1e9, p, 'steady_only', out);
}



// ------------------------------------------------------------------------------------------------------- calculs à la main
function runHandAero(): VerifResult {
  const t0 = performance.now();
  const v = rocket();
  const alpha = (30 * Math.PI) / 180;
  const q = 20_000;
  const ecn = v.aero.etaFiniteCyl * v.aero.cDnCrossflow;
  const pot = Math.sin(2 * alpha) * Math.cos(alpha / 2);
  const visc = ecn * (245 / S_REF) * Math.sin(alpha) ** 2;
  const cn = pot + visc;
  const k = (680 - S_REF * (70 - 44)) / (S_REF * D);
  const cm = k * pot + visc * ((44 - 35) / D);
  const r = aeroCall(v, alpha, Math.PI / 2, 300, q);
  const steps = [
    String.raw`\text{Surface de référence : } A_r=\frac{\pi D^2}{4}=${S_REF.toFixed(4)}\ \text{m}^2,\quad \eta C_{d_n}=0{,}72\times1{,}15=${ecn.toFixed(3)}`,
    String.raw`\text{Terme potentiel à } 30^\circ : \sin 60^\circ\cos 15^\circ=${pot.toFixed(5)}`,
    String.raw`\text{Terme visqueux : } \eta C_{d_n}\frac{A_p}{A_r}\sin^2 30^\circ=${ecn.toFixed(3)}\times\frac{245}{${S_REF.toFixed(3)}}\times0{,}25=${visc.toFixed(5)}`,
    String.raw`C_N=${pot.toFixed(5)}+${visc.toFixed(5)}=${cn.toFixed(5)}\ \Rightarrow\ N=q A_r C_N=${(q * S_REF * cn).toFixed(0)}\ \text{N}`,
    String.raw`C_m=\frac{V-A_b(\ell-x_m)}{A_r D}\,\text{pot}+\text{visc}\,\frac{x_m-x_c}{D}=${k.toFixed(4)}\times${pot.toFixed(5)}+${visc.toFixed(5)}\times${((44 - 35) / D).toFixed(4)}=${cm.toFixed(4)}`,
    String.raw`\text{Noyau : } N=${Math.hypot(r.f[1]!, r.f[2]!).toFixed(0)}\ \text{N},\quad C_m=${(r.m[1]! / (q * S_REF * D)).toFixed(4)}`,
  ];
  const rows: VerifRow[] = [
    rowMax('Force normale à 30° : noyau contre le calcul à la main, écart relatif', Math.hypot(r.f[1]!, r.f[2]!) / (q * S_REF * cn) - 1, 1e-12, '(relatif)'),
    rowMax('Coefficient de moment à 30° : noyau contre le calcul à la main, écart relatif', r.m[1]! / (q * S_REF * D) / cm - 1, 1e-12, '(relatif)'),
  ];
  return finish('fm-calcul-aero', t0, rows, [], steps);
}

function runHandJet(): VerifResult {
  const t0 = performance.now();
  const c = L_EXIT * L_EXIT + (R_EXIT * R_EXIT) / 4;
  const iy = 150_000;
  const dIdt = -(MDOT / 8000) * 110_000;
  const w = 0.08;
  const wdot = (-(dIdt + MDOT * c) * w) / iy;
  const on = angularAccel(new FixedGimbal(0, 0), true);
  const off = angularAccel(new FixedGimbal(0, 0), false);
  const steps = [
    String.raw`\text{Gaz éjecté en } (-l,\,y,\,z)\ \text{dans un corps qui tourne à } \omega_y:\quad \vec r\times(\vec\omega\times\vec r)\big|_y=\omega_y\,(l^2+z^2)`,
    String.raw`\text{Moyenne sur le disque de rayon } R:\ \langle z^2
angle=\frac{R^2}{4}\ \Rightarrow\ C=l^2+\frac{R^2}{4}=${L_EXIT}^2+\frac{${R_EXIT}^2}{4}=${c.toFixed(4)}\ \text{m}^2`,
    String.raw`\dot I_y=-\frac{\dot m}{\Delta m}\,\Delta I_y=-\frac{${MDOT}}{8000}\times110000=${dIdt.toFixed(1)}\ \text{kg·m}^2/\text{s}`,
    String.raw`I_y\dot\omega_y=-(\dot I_y+\dot m\,C)\,\omega_y\ \Rightarrow\ \dot\omega_y=-\frac{(${dIdt.toFixed(1)}+${(MDOT * c).toFixed(1)})\times${w}}{${iy}}=${wdot.toExponential(4)}\ \text{rad/s}^2`,
    String.raw`\text{Noyau (ON − OFF) : } ${(on.wdot[1]! - off.wdot[1]!).toExponential(4)}\ \text{rad/s}^2`,
  ];
  const rows: VerifRow[] = [rowMax('Jet damping en tangage : noyau (ON − OFF) contre le calcul à la main, écart', on.wdot[1]! - off.wdot[1]! - wdot, 1e-8, 'rad/s²')];
  return finish('fm-calcul-jet', t0, rows, [], steps);
}

export const FORCES_RUNNERS: Record<string, () => VerifResult> = {
  'fm-aero-jorgensen': runAeroJorgensen,
  'fm-aero-robuste': runAeroRobust,
  'fm-aero-amortissement': runAeroDamping,
  'fm-jet-damping': runJetDamping,
  'fm-tvc-poussee': runTvc,
  'fm-poussee-bilan': runThrustBalance,
  'fm-calcul-aero': runHandAero,
  'fm-calcul-jet': runHandJet,
};
