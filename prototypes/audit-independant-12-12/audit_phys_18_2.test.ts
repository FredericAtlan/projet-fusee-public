import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_N1_FLAGS,
  DEG_TO_RAD,
  DIAG_INDEX,
  STATE_INDEX,
  auditInterfaceGraph,
  parsePropulsionTableSpec,
  parseVehicleSpec,
  type GncCommand,
  type GncController,
  type GncObservation,
  type ScenarioSpec,
  type VehicleSpec,
} from '@projetfusee/specs';
import {
  KERNEL_N1_EXTERNAL_INPUTS,
  KERNEL_N1_EXTERNAL_OUTPUTS,
  PropulsionTableModel,
  RocketKernel,
  ecefToGeodetic,
  geodeticToEcef,
  gravityJ2Eci,
  jetDampingTorqueBody,
  jorgensenNormalAndMoment,
} from '@projetfusee/kernel';
import {
  AttitudeHoldController,
  NullController,
  createProgrammeN2Controller,
} from '@projetfusee/gnc';
import {
  checkSeriesAgainstNasaEnvelope,
  computeSeriesError,
  parseNumericCsv,
  type NasaEnvelopeFile,
} from '@projetfusee/analysis';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');

function loadGenerique() {
  const veh = parseVehicleSpec(
    JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'data/vehicles/generique.json'), 'utf-8')),
  );
  const prop = parsePropulsionTableSpec(
    JSON.parse(
      fs.readFileSync(path.join(REPO_ROOT, 'data/tables/propulsion_0d_generique.json'), 'utf-8'),
    ),
  );
  return { veh, prop };
}

function makeSphereVehicle(): VehicleSpec {
  return {
    schemaVersion: '1.0',
    name: 'Sphère NASA Atmos 06',
    status: 'NASA/TM-2015-218675 Atmos Case 06',
    mass: { m0Kg: 14.5939, mDryKg: 14.5939 },
    inertia: {
      // Inertie du site NESC Academy (3,6 slug·ft² = 4,881 kg·m²) ; l'ancienne valeur 0,0488 était 100 fois trop faible (sans effet sur la trajectoire).
      fullBodyKgM2: [4.881, 4.881, 4.881],
      dryBodyKgM2: [4.881, 4.881, 4.881],
    },
    geometry: {
      lengthM: 0.1524,
      diameterM: 0.1524,
      sRefM2: 0.01824,
      volumeM3: 0.00185,
      planformM2: 0.01824,
      xCgFromNoseM: 0.0762,
      xPlanformCentroidFromNoseM: 0.0762,
    },
    aero: {
      cd0: 0.1,
      cdTransonicPeak: 0.22,
      cNaLinear: 0.0,
      cmQ: 0.0,
      cDnCrossflow: 0.0,
      etaFiniteCyl: 0.0,
      xCgToCpFixedM: 0.0,
      model: 'constant_cd',
    },
    propulsion: {
      source: 'aucune',
      tRegimeS: 1.0,
      lExitFromCgM: 0.0,
      releaseThrustFraction: 0.0,
    },
    pad: { towerHeightM: 22.0, towerGapM: 3.5 },
  };
}


import { WGS84_MU, WGS84_RE, WGS84_J2, WGS84_OMEGA_E, WGS84_RP, WGS84_E2, WGS84_F } from '@projetfusee/specs';

const noAtm = (over: Partial<ScenarioSpec['flags']> = {}) => ({ ...DEFAULT_N1_FLAGS, atmosphere: false, jetDamping: false, transonicDragBump: false, earthJ2: false, earthRotation: false, ...over });
function mkSc(flags: ScenarioSpec['flags'], lat: number, alt: number, vNed: [number, number, number], dt: number): ScenarioSpec {
  return { id: 'AUD', title: 'audit', initial: { latDeg: lat, lonDeg: 0, altM: alt, azimuthDeg: 90, pitchDeg: 90, vNed0: vNed }, flags, propulsionMode: 'steady_only', dtInternalS: dt, prngSeed: 1 };
}
let R0 = [0, 0, 0];
const setR0 = (lat: number, alt: number) => { const o = new Float64Array(3); geodeticToEcef(lat * DEG_TO_RAD, 0, alt, o); R0 = [o[0]!, o[1]!, o[2]!]; };
const eci = (v: any) => [R0[0]! + v.state[STATE_INDEX.DR_ECI_X]!, R0[1]! + v.state[STATE_INDEX.DR_ECI_Y]!, R0[2]! + v.state[STATE_INDEX.DR_ECI_Z]!, v.state[STATE_INDEX.V_ECI_X]!, v.state[STATE_INDEX.V_ECI_Y]!, v.state[STATE_INDEX.V_ECI_Z]!];

describe('AUDIT physiques 18 (intégration) et 2 (Terre)', () => {
  it('A1. orbite circulaire : convergence RK4 et conservation de l’énergie', () => {
    const r0 = WGS84_RE + 400_000; const vc = Math.sqrt(WGS84_MU / r0); const T = 2 * Math.PI * Math.sqrt(r0 ** 3 / WGS84_MU);
    console.log(`\n[A1] orbite circulaire équatoriale 400 km, sans J2, sans rotation, sans air : T = ${T.toFixed(3)} s, vc = ${vc.toFixed(3)} m/s`);
    let prev = 0;
    for (const h of [8, 4, 2, 1, 0.5]) {
      setR0(0, 400_000); const k = new RocketKernel(); let v = k.reset(makeSphereVehicle(), mkSc(noAtm(), 0, 400_000, [0, vc, 0], h), new NullController());
      const s0 = eci(v); const e0 = 0.5 * (s0[3]! ** 2 + s0[4]! ** 2 + s0[5]! ** 2) - WGS84_MU / Math.hypot(s0[0]!, s0[1]!, s0[2]!);
      const nF = Math.floor(T / h); let maxE = 0, maxR = 0;
      for (let i = 0; i < nF; i++) { v = k.step_frame(h); const s = eci(v); const r = Math.hypot(s[0]!, s[1]!, s[2]!); const e = 0.5 * (s[3]! ** 2 + s[4]! ** 2 + s[5]! ** 2) - WGS84_MU / r; maxE = Math.max(maxE, Math.abs((e - e0) / e0)); maxR = Math.max(maxR, Math.abs(r - r0)); }
      const rest = T - nF * h; if (rest > 1e-9) v = k.step_frame(rest);
      const s = eci(v); const err = Math.hypot(s[0]! - s0[0]!, s[1]! - s0[1]!, s[2]! - s0[2]!);
      console.log(`  h = ${String(h).padEnd(4)} s : erreur de retour après 1 période ${err.toExponential(3)} m${prev ? `  (rapport ${(prev / err).toFixed(1)}, ordre ${Math.log2(prev / err).toFixed(2)})` : ''} ; dérive relative max d'énergie ${maxE.toExponential(2)} ; écart de rayon max ${maxR.toExponential(2)} m`);
      prev = err;
    }
  });

  it('B1. constantes et géométrie WGS-84', () => {
    console.log(`\n[B1] a = ${WGS84_RE}, 1/f = ${(1 / WGS84_F).toFixed(9)}, b = ${WGS84_RP.toFixed(6)} (réf. 6356752.314245), e² = ${WGS84_E2.toFixed(14)} (réf. 0.00669437999014), μ = ${WGS84_MU}, ω = ${WGS84_OMEGA_E}, J2 = ${WGS84_J2} (réf. EGM96 1.08262982e-3 : écart relatif ${(Math.abs(WGS84_J2 - 1.08262982e-3) / 1.08262982e-3).toExponential(2)})`);
    const o = new Float64Array(3); geodeticToEcef(0, 0, 0, o); const eq = [o[0], o[2]]; geodeticToEcef(Math.PI / 2, 0, 0, o); const po = [o[0], o[2]];
    console.log(`     équateur -> (${eq[0]}, ${eq[1]}) ; pôle -> (${po[0]!.toExponential(2)}, ${po[1]})`);
    const geo = { latRad: 0, lonRad: 0, altM: 0 }; let worst = 0;
    let seed = 12345; const rnd = () => { seed = (seed * 1664525 + 1013904223) % 4294967296; return seed / 4294967296; };
    for (let i = 0; i < 20000; i++) { const lat = (rnd() - 0.5) * Math.PI, lon = (rnd() - 0.5) * 2 * Math.PI, alt = -1000 + rnd() * 3e7; geodeticToEcef(lat, lon, alt, o); ecefToGeodetic(o[0]!, o[1]!, o[2]!, geo); worst = Math.max(worst, Math.abs(geo.altM - alt), Math.abs(geo.latRad - lat) * 6.4e6); }
    let wp = 0; for (const lat of [90, 89.9999999, 89.999, -90, -89.9999999, 0, 1e-9]) for (const alt of [0, 1e5, 4e7]) { geodeticToEcef(lat * DEG_TO_RAD, 0.3, alt, o); ecefToGeodetic(o[0]!, o[1]!, o[2]!, geo); wp = Math.max(wp, Math.abs(geo.altM - alt), Math.abs(geo.latRad - lat * DEG_TO_RAD) * 6.4e6); }
    console.log(`     aller-retour aux pôles et à l'équateur (±90°, ±89,9999999°, 0°, altitudes 0 à 40 000 km) : écart max ${wp.toExponential(2)} m`);
    console.log(`     aller-retour géodésique sur 20 000 points (alt -1 km à 30 000 km, tous latitudes) : écart max ${worst.toExponential(2)} m`);
  });

  it('B2. gravité J2 : gradient du potentiel (indépendant de la formule fermée)', () => {
    const U = (x: number, y: number, z: number) => { const r = Math.hypot(x, y, z); return (WGS84_MU / r) * (1 - WGS84_J2 * (WGS84_RE / r) ** 2 * 0.5 * (3 * z * z / (r * r) - 1)); };
    const g = new Float64Array(3); let worst = 0; const hh = 1.0;
    for (const [lat, lon, alt] of [[0, 0, 0], [28.5, -80.6, 0], [45, 30, 0], [89, 0, 0], [51.6, 100, 4e5], [10, 200, 3.6e7]] as const) {
      const o = new Float64Array(3); geodeticToEcef(lat * DEG_TO_RAD, lon * DEG_TO_RAD, alt, o);
      gravityJ2Eci(o[0]!, o[1]!, o[2]!, g);
      const num = [(U(o[0]! + hh, o[1]!, o[2]!) - U(o[0]! - hh, o[1]!, o[2]!)) / (2 * hh), (U(o[0]!, o[1]! + hh, o[2]!) - U(o[0]!, o[1]! - hh, o[2]!)) / (2 * hh), (U(o[0]!, o[1]!, o[2]! + hh) - U(o[0]!, o[1]!, o[2]! - hh)) / (2 * hh)];
      const rel = Math.hypot(g[0]! - num[0]!, g[1]! - num[1]!, g[2]! - num[2]!) / Math.hypot(...(num as [number, number, number]));
      worst = Math.max(worst, rel);
    }
    console.log(`\n[B2] gravityJ2Eci contre le gradient numérique du potentiel U = μ/r [1 − J2 (Re/r)² P2(sinφ)] : écart relatif max ${worst.toExponential(2)} (6 points, de la surface à l'orbite géostationnaire)`);
    // pesanteur effective (gravité + force centrifuge) contre la formule de Somigliana
    const somigliana = (lat: number) => { const s2 = Math.sin(lat) ** 2; return 9.7803253359 * (1 + 0.00193185265241 * s2) / Math.sqrt(1 - WGS84_E2 * s2); };
    for (const latDeg of [0, 30, 45, 60, 90]) { const lat = latDeg * DEG_TO_RAD; const o = new Float64Array(3); geodeticToEcef(lat, 0, 0, o); gravityJ2Eci(o[0]!, o[1]!, o[2]!, g); const ax = g[0]! + WGS84_OMEGA_E ** 2 * o[0]!, ay = g[1]!, az = g[2]!; const geff = Math.hypot(ax, ay, az); console.log(`     pesanteur effective lat ${String(latDeg).padStart(2)}° : calculée ${geff.toFixed(5)} ; Somigliana ${somigliana(lat).toFixed(5)} ; écart ${(geff - somigliana(lat)).toExponential(2)} m/s²`); }
  });

  it('B3. précession du nœud due à J2 contre la théorie séculaire', () => {
    const alt = 500_000; const r0 = WGS84_RE + alt; const vc = Math.sqrt(WGS84_MU / r0); const incl = 51.6 * DEG_TO_RAD; const n = Math.sqrt(WGS84_MU / r0 ** 3);
    const T = 2 * Math.PI / n; const nOrb = 15; const h = 2;
    const run = (j2: boolean) => { setR0(0, alt); const k = new RocketKernel(); let v = k.reset(makeSphereVehicle(), mkSc(noAtm({ earthJ2: j2 }), 0, alt, [vc * Math.sin(incl), vc * Math.cos(incl), 0], h), new NullController());
      const raan = (s: number[]) => { const hx = s[1]! * s[5]! - s[2]! * s[4]!, hy = s[2]! * s[3]! - s[0]! * s[5]!; return Math.atan2(hx, -hy); };
      const O0 = raan(eci(v)); const nF = Math.round(nOrb * T / h); for (let i = 0; i < nF; i++) v = k.step_frame(h); let d = raan(eci(v)) - O0; return { dOmegaDeg: d / DEG_TO_RAD, tS: nF * h }; };
    const on = run(true), off = run(false);
    const rate = -1.5 * WGS84_J2 * n * (WGS84_RE / r0) ** 2 * Math.cos(incl) / DEG_TO_RAD * 86400;
    const simRate = on.dOmegaDeg / on.tS * 86400;
    console.log(`\n[B3] orbite 500 km, i = 51,6°, ${nOrb} orbites (${(on.tS / 3600).toFixed(2)} h) : précession simulée avec J2 = ${simRate.toFixed(4)} °/jour ; théorie séculaire −1,5 J2 n (Re/p)² cos i = ${rate.toFixed(4)} °/jour (écart ${(100 * (simRate - rate) / rate).toFixed(2)} %) ; sans J2 : ${(off.dOmegaDeg / off.tS * 86400).toExponential(2)} °/jour`);
  });

  it('B4. déviation vers l’Est en chute libre (Coriolis) contre la théorie, avec et sans rotation', () => {
    const H = 1000, latDeg = 45; const g0 = 9.80665; // g local calculé plus bas
    for (const rot of [true, false]) {
      const k = new RocketKernel(); let v = k.reset(makeSphereVehicle(), mkSc({ ...noAtm({ earthRotation: rot }), earthJ2: true }, latDeg, H, [0, 0, 0], 0.01), new NullController());
      let t = 0; const dt = 0.05; let prevAlt = H; let prevE = 0, prevN = 0;
      let lastE = 0, lastN = 0;
      while (v.diag[DIAG_INDEX.ALT_M]! > 0) { prevAlt = v.diag[DIAG_INDEX.ALT_M]!; prevE = v.diag[DIAG_INDEX.V_NED_E]!; prevN = v.diag[DIAG_INDEX.V_NED_N]!; v = k.step_frame(dt); t += dt; }
      // interpolation au contact
      const a1 = v.diag[DIAG_INDEX.ALT_M]!; const f = prevAlt / (prevAlt - a1); const tc = t - dt + f * dt;
      console.log(`${rot ? '\n[B4] chute libre de 1000 m à 45° de latitude, sans air :' : ''}\n     rotation ${rot ? 'ON ' : 'OFF'} : durée de chute ${tc.toFixed(3)} s ; vitesse Est ${(prevE + f * (v.diag[DIAG_INDEX.V_NED_E]! - prevE)).toExponential(4)} m/s ; vitesse Nord ${(prevN + f * (v.diag[DIAG_INDEX.V_NED_N]! - prevN)).toExponential(3)} m/s (interpolées à l'instant du contact)`);
    }
    // théorie : déviation Est = (1/3) ω g cosφ t³ (vitesse Est = ω g cosφ t²) ; g local vertical depuis le calcul du noyau (durée de chute)
    const lat = latDeg * DEG_TO_RAD; const s2 = Math.sin(lat) ** 2; const gS = 9.7803253359 * (1 + 0.00193185265241 * s2) / Math.sqrt(1 - WGS84_E2 * s2);
    const gMoy = gS - 3.086e-6 * H / 2; const tTh = Math.sqrt(2 * H / gMoy);
    console.log(`     théorie : g de Somigliana ${gS.toFixed(5)} (moyenne sur la chute ${gMoy.toFixed(5)}) → t = ${tTh.toFixed(3)} s ; vitesse Est = ω g cosφ t² = ${(WGS84_OMEGA_E * gMoy * Math.cos(lat) * tTh ** 2).toExponential(4)} m/s (simulée 1.034e-1 : à comparer)`);
  });
});
