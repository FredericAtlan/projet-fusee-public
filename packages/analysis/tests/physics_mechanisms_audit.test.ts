import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_N1_FLAGS,
  DEG_TO_RAD,
  DIAG_INDEX,
  G0,
  P_SL,
  RAD_TO_DEG,
  R_EARTH_STD,
  STATE_INDEX,
  WGS84_J2,
  WGS84_MU,
  WGS84_OMEGA_E,
  WGS84_RE,
  WGS84_RP,
  parsePropulsionTableSpec,
  parseVehicleSpec,
  type ScenarioSpec,
} from '@projetfusee/specs';
import {
  BiquadNotchFilter,
  CoupledFlexibleRocket,
  DEFAULT_EMA_PARAMS,
  DEFAULT_FLEX_PARAMS,
  DEFAULT_PAD_PARAMS,
  DrydenLateralTurbulence,
  EmaActuator5thOrder,
  PadHoldDownSystem,
  PropulsionTableModel,
  RocketKernel,
  WindField3D,
  boosterRetroCd,
  buildFalcon9AscentPropulsionTable,
  computeAeroBodyForces,
  computeCylindricalSloshMode,
  gravityJ2Eci,
  gridFinEffectiveness,
  gust1MinusCos,
  jetDampingTorqueBody,
  jorgensenNormalAndMoment,
  simulateFullReturn,
  simulateLandingBurn,
  simulatePadLiftoffTwang,
  us76Atmosphere,
} from '@projetfusee/kernel';
import {
  ConvexFreeTfGuidance,
  GravityTurnController,
  NullController,
  createProgrammeN2Controller,
  evaluateConvexProfileForTf,
} from '@projetfusee/gnc';
import {
  evaluateExactMargins17,
  evaluateOpenLoopFrfDirect,
  evaluatePadLinearStability,
  linearizePlant15,
  runConcordanceC4,
} from '../src/index.js';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const vehN2 = parseVehicleSpec(JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'data/vehicles/generique.json'), 'utf8')));
const propN2 = parsePropulsionTableSpec(
  JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'data/tables/propulsion_0d_generique.json'), 'utf8')),
);
const vehF9 = parseVehicleSpec(JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'data/vehicles/falcon9.json'), 'utf8')));
const propF9 = buildFalcon9AscentPropulsionTable(vehF9);

describe('Audit minutieux des 22 mécaniques physiques (équations, signes, invariants, A/B)', () => {
  it('1. mouvement-6dof : conservation moment cinétique & énergie rotationnelle libre, quaternion unitaire et vide vrai', () => {
    // Rotation libre sans couple sur corps asymétrique : ||L|| et E_rot invariants
    const asymVeh = {
      ...vehN2,
      inertia: {
        fullBodyKgM2: [100, 250, 400] as [number, number, number],
        dryBodyKgM2: [100, 250, 400] as [number, number, number],
      },
    };
    const kRot = new RocketKernel();
    const scRot: ScenarioSpec = {
      id: 'audit-6dof-free-rot',
      title: 'Rotation libre asymétrique',
      initial: { latDeg: 0, lonDeg: 0, altM: 400_000, azimuthDeg: 90, pitchDeg: 90, omegaB0: [0.5, 0.3, -0.4] },
      flags: { ...DEFAULT_N1_FLAGS, earthRotation: false, earthJ2: false, atmosphere: false, jetDamping: false },
      propulsionMode: 'none',
      dtInternalS: 0.01,
      prngSeed: 1,
    };
    kRot.reset(asymVeh, scRot, new NullController());
    const l0 = Math.hypot(100 * 0.5, 250 * 0.3, 400 * -0.4);
    const e0 = 0.5 * (100 * 0.25 + 250 * 0.09 + 400 * 0.16);
    const vr = kRot.step_frame(30.0);
    const wx = vr.state[STATE_INDEX.OMEGA_X]!;
    const wy = vr.state[STATE_INDEX.OMEGA_Y]!;
    const wz = vr.state[STATE_INDEX.OMEGA_Z]!;
    const l1 = Math.hypot(100 * wx, 250 * wy, 400 * wz);
    const e1 = 0.5 * (100 * wx * wx + 250 * wy * wy + 400 * wz * wz);
    expect(Math.abs(l1 - l0) / l0).toBeLessThan(1e-10);
    expect(Math.abs(e1 - e0) / e0).toBeLessThan(1e-10);
    expect(vr.maxQuatNormErr).toBeLessThan(1e-12);

    // Régression fix bug #1 : flags.atmosphere=false => pAmb=0, qDyn=0, Mach=0, T=T_vac
    const kVac = new RocketKernel();
    const vVac0 = kVac.reset(
      vehN2,
      {
        ...scRot,
        initial: { latDeg: 0, lonDeg: 0, altM: 0, azimuthDeg: 90, pitchDeg: 90 },
        propulsionMode: 'steady_only',
      },
      createProgrammeN2Controller(0.92, 0.67),
      propN2,
    );
    expect(vVac0.diag[DIAG_INDEX.P_AMB_PA]).toBe(0.0);
    expect(vVac0.diag[DIAG_INDEX.Q_DYN_PA]).toBe(0.0);
    expect(vVac0.diag[DIAG_INDEX.MACH]).toBe(0.0);
    expect(Math.abs(vVac0.diag[DIAG_INDEX.THRUST_N]! - propN2.steadyState.thrustVacSsN)).toBeLessThan(1e-3);
    const vVac30 = kVac.step_frame(30.0);
    expect(vVac30.diag[DIAG_INDEX.Q_DYN_PA]).toBe(0.0);
    expect(vVac30.diag[DIAG_INDEX.THROTTLE]).toBe(1.0); // aucun creux Max-Q fantôme dans le vide
  });

  it('2. terre : J2 analytique exact (équateur & pôle) et déviation de Coriolis en chute libre', () => {
    const gEq = new Float64Array(3);
    const gPol = new Float64Array(3);
    gravityJ2Eci(WGS84_RE, 0, 0, gEq);
    gravityJ2Eci(0, 0, WGS84_RP, gPol);
    const gEqAna = (WGS84_MU / (WGS84_RE * WGS84_RE)) * (1.0 + 1.5 * WGS84_J2);
    const gPolAna = (WGS84_MU / (WGS84_RP * WGS84_RP)) * (1.0 - 3.0 * WGS84_J2 * (WGS84_RE / WGS84_RP) ** 2);
    expect(Math.abs(Math.abs(gEq[0]!) - gEqAna)).toBeLessThan(1e-12);
    expect(Math.abs(Math.abs(gPol[2]!) - gPolAna)).toBeLessThan(1e-12);

    // Chute libre 10 s dans le vide à l'équateur : déviation Est = (1/3) * omega_e * g * t^3
    const k = new RocketKernel();
    k.reset(
      { ...vehN2, mass: { m0Kg: 10, mDryKg: 10 } },
      {
        id: 'coriolis-fall',
        title: 'Coriolis',
        initial: { latDeg: 0, lonDeg: 0, altM: 10_000, azimuthDeg: 90, pitchDeg: 90 },
        flags: { ...DEFAULT_N1_FLAGS, atmosphere: false, earthJ2: false, earthRotation: true, jetDamping: false },
        propulsionMode: 'none',
        dtInternalS: 0.01,
        prngSeed: 1,
      },
      new NullController(),
    );
    const vc = k.step_frame(10.0);
    const dEastM = vc.diag[DIAG_INDEX.LON_DEG]! * DEG_TO_RAD * (WGS84_RE + 9_500);
    const gLoc = WGS84_MU / (WGS84_RE + 10_000) ** 2;
    const dEastAna = (1.0 / 3.0) * WGS84_OMEGA_E * gLoc * 1000.0;
    expect(Math.abs(dEastM - dEastAna) / dEastAna).toBeLessThan(0.02);
  });

  it('3 & 4. moteur-chambre et tuyere-decollement : T_vac - T_sl = p_sl*Ae, Falcon 9 et side-loads startup', () => {
    const mN2 = new PropulsionTableModel(propN2);
    const outSl = { thrustN: 0, mdotKgS: 0, xSepM: 0, sideLoadN: 0 };
    const outVac = { thrustN: 0, mdotKgS: 0, xSepM: 0, sideLoadN: 0 };
    mN2.evaluate(10.0, P_SL, 'full_startup_table', outSl);
    mN2.evaluate(10.0, 0.0, 'full_startup_table', outVac);
    expect(Math.abs(outVac.thrustN - outSl.thrustN - P_SL * propN2.steadyState.areaExitM2)).toBeLessThan(1e-4);

    let maxXSep = 0.0;
    let maxSide = 0.0;
    for (let t = 0.0; t <= 8.0; t += 0.02) {
      mN2.evaluate(t, P_SL, 'full_startup_table', outSl);
      if (outSl.xSepM > maxXSep) maxXSep = outSl.xSepM;
      if (Math.abs(outSl.sideLoadN) > maxSide) maxSide = Math.abs(outSl.sideLoadN);
    }
    expect(maxXSep).toBeGreaterThan(0.5);
    expect(maxSide).toBeGreaterThan(500.0);
    mN2.evaluate(10.0, P_SL, 'full_startup_table', outSl);
    expect(outSl.sideLoadN).toBe(0.0);

    const mF9 = new PropulsionTableModel(propF9);
    mF9.evaluate(5.0, P_SL, 'full_startup_table', outSl);
    mF9.evaluate(5.0, 0.0, 'full_startup_table', outVac);
    expect(Math.abs(outSl.thrustN - 7_605_000)).toBeLessThan(10.0);
    expect(Math.abs(outVac.thrustN - 8_226_000)).toBeLessThan(10.0);
  });

  it('5. atmosphere : couches géopotentielles US76 (0-71 km) et viscosité de Sutherland exactes', () => {
    const a = { temperatureK: 0, pressurePa: 0, densityKgM3: 0, soundSpeedMS: 0, dynamicViscosityPaS: 0 };
    const geopToGeom = (H: number) => (R_EARTH_STD * H) / (R_EARTH_STD - H);
    const layers = [
      { H: 0, T: 288.15, P: 101_325.0 },
      { H: 11_000, T: 216.65, P: 22_632.06397346291 },
      { H: 20_000, T: 216.65, P: 5_474.8886696777745 },
      { H: 32_000, T: 228.65, P: 868.0186847552279 },
      { H: 47_000, T: 270.65, P: 110.90630555496608 },
      { H: 71_000, T: 214.65, P: 3.956420428040732 },
    ];
    for (const c of layers) {
      us76Atmosphere(geopToGeom(c.H), a);
      expect(Math.abs(a.temperatureK - c.T)).toBeLessThan(1e-9);
      expect(Math.abs(a.pressurePa - c.P) / c.P).toBeLessThan(1e-5);
    }
    us76Atmosphere(0.0, a);
    expect(Math.abs(a.dynamicViscosityPaS - 1.7894e-5) / 1.7894e-5).toBeLessThan(1e-3);
  });

  it('6. vent : rafale 1-cos, variance empirique Dryden (Madden 2019) et invariance dtFrame dans RocketKernel', () => {
    expect(gust1MinusCos(0.75, 15.0, 1.5)).toBeCloseTo(15.0, 12);
    expect(gust1MinusCos(0.0, 15.0, 1.5)).toBe(0.0);
    expect(gust1MinusCos(1.5, 15.0, 1.5)).toBe(0.0);

    const sigma = 2.5;
    const dry = new DrydenLateralTurbulence(sigma, 200.0, 12345);
    let sum2 = 0.0;
    const nTot = 80_000;
    const burn = 15_000;
    for (let i = 0; i < nTot; i += 1) {
      const w = dry.step(100.0, 0.005);
      if (i >= burn) sum2 += w * w;
    }
    const empSigma = Math.sqrt(sum2 / (nTot - burn));
    expect(Math.abs(empSigma - sigma) / sigma).toBeLessThan(0.1);

    // Régression fix bug #2 : step_frame(5.0) vs 5 x step_frame(1.0) avec windAndDryden=true strictement identiques
    const sc: ScenarioSpec = {
      id: 'dryden-frame-inv',
      title: 'Invariance dtFrame Dryden',
      initial: { latDeg: 28.5, lonDeg: -80.6, altM: 0, azimuthDeg: 90, pitchDeg: 89.0 },
      flags: { ...DEFAULT_N1_FLAGS, windAndDryden: true },
      propulsionMode: 'steady_only',
      dtInternalS: 0.01,
      prngSeed: 42,
    };
    const wCfg = { meanSurfaceMS: 10.0, directionDeg: 90.0, drydenSigmaMS: 2.0, seed: 42 };
    const k1 = new RocketKernel();
    k1.setWindField(wCfg);
    k1.reset(vehN2, sc, createProgrammeN2Controller(0.92, 0.67), propN2);
    const vBig = k1.step_frame(5.0);

    const k2 = new RocketKernel();
    k2.setWindField(wCfg);
    k2.reset(vehN2, sc, createProgrammeN2Controller(0.92, 0.67), propN2);
    let vSmall = k2.step_frame(1.0);
    for (let i = 1; i < 5; i += 1) vSmall = k2.step_frame(1.0);

    expect(Math.abs(vBig.diag[DIAG_INDEX.ALT_M]! - vSmall.diag[DIAG_INDEX.ALT_M]!)).toBeLessThan(1e-9);
    expect(Math.abs(vBig.state[STATE_INDEX.DRYDEN_START]! - vSmall.state[STATE_INDEX.DRYDEN_START]!)).toBeLessThan(1e-9);
  });

  it('7 & 8. aero-basculement (Jorgensen 0-180°, invariance roulis 3D, C_mq) et jet-damping d’Eke', () => {
    const j = { cN: 0, cM: 0, xAcM: 0, armCpAheadCgM: 0 };
    jorgensenNormalAndMoment(0.0, vehN2, j);
    expect(j.cN).toBe(0.0);
    jorgensenNormalAndMoment(1e-5, vehN2, j);
    expect(Math.abs(j.cN / 1e-5 - 2.0)).toBeLessThan(5e-4);
    jorgensenNormalAndMoment(0.5 * Math.PI, vehN2, j);
    const cn90Ana =
      vehN2.aero.etaFiniteCyl * vehN2.aero.cDnCrossflow * (vehN2.geometry.planformM2 / vehN2.geometry.sRefM2);
    expect(Math.abs(j.cN - cn90Ana)).toBeLessThan(1e-9);
    jorgensenNormalAndMoment(Math.PI, vehN2, j);
    expect(Math.abs(j.cN)).toBeLessThan(1e-12);

    // Invariance 3D par rotation autour de X_B
    const f1 = new Float64Array(3);
    const m1 = new Float64Array(3);
    const f2 = new Float64Array(3);
    const m2 = new Float64Array(3);
    const v = 200.0;
    const al = 15.0 * DEG_TO_RAD;
    const vx = v * Math.cos(al);
    const vp = v * Math.sin(al);
    computeAeroBodyForces(vx, 0, vp, v, 25_000, 1.05, 0, 0, vehN2, 'jorgensen', true, j, f1, m1);
    const phi = 0.73;
    computeAeroBodyForces(vx, vp * Math.sin(phi), vp * Math.cos(phi), v, 25_000, 1.05, 0, 0, vehN2, 'jorgensen', true, j, f2, m2);
    expect(Math.abs(Math.hypot(f1[1]!, f1[2]!) - Math.hypot(f2[1]!, f2[2]!))).toBeLessThan(1e-9);
    expect(Math.abs(Math.hypot(m1[1]!, m1[2]!) - Math.hypot(m2[1]!, m2[2]!))).toBeLessThan(1e-9);
    expect(f1[2]!).toBeLessThan(0.0);
    expect(m1[1]!).toBeGreaterThan(0.0); // CP devant CG => moment déstabilisant

    // Amortissement C_mq
    const fD = new Float64Array(3);
    const mD = new Float64Array(3);
    computeAeroBodyForces(v, 0, 0, v, 25_000, 0.8, 0.5, 0, vehN2, 'jorgensen', false, j, fD, mD);
    expect(mD[1]!).toBeLessThan(0.0);

    // Jet damping d'Eke sur Micro-N2 et Falcon 9
    const mJet = new Float64Array(3);
    const iDotF9 =
      -(2697.0 / (vehF9.mass.m0Kg - vehF9.mass.mDryKg)) *
      (vehF9.inertia.fullBodyKgM2[1] - vehF9.inertia.dryBodyKgM2[1]);
    jetDampingTorqueBody(0.1, -0.2, 2697.0, 25.0, 1.4, iDotF9, mJet);
    expect(mJet[0]).toBe(0.0);
    expect(mJet[1]!).toBeLessThan(0.0);
    expect(mJet[2]!).toBeGreaterThan(0.0);
  });

  it('9, 10 & 11. flexion (Orr 5-DDL + D1), tail-wags-dog (zéros exacts) et ballottement (JSR 2021 + Miles 1958)', () => {
    // Conservation hamiltonienne (T=0, sans amortissement ni aéro)
    const rHam = new CoupledFlexibleRocket({ ...DEFAULT_FLEX_PARAMS, thrustN: 0.0 }, { aeroEnabled: false, dampingEnabled: false, sloshEnabled: true });
    const q = new Float64Array([0, 0.01, 0.02, 0.5, -0.2]);
    const qd = new Float64Array([0, 0.02, -0.05, 1.0, 0.8]);
    const e0 = rHam.mechanicalEnergy(q, qd);
    const dt = 0.0005;
    for (let step = 0; step < 1000; step += 1) {
      const ev = (qa: Float64Array, qda: Float64Array, out: Float64Array) =>
        rHam.accelerations(qa, 0, qda, 0, 0, 0, 0, 0, out, 0);
      const k1q = qd.slice(), k1v = new Float64Array(5); ev(q, qd, k1v);
      const q2 = q.map((val, i) => val + 0.5 * dt * k1q[i]!), v2 = qd.map((val, i) => val + 0.5 * dt * k1v[i]!);
      const k2q = v2.slice(), k2v = new Float64Array(5); ev(q2, v2, k2v);
      const q3 = q.map((val, i) => val + 0.5 * dt * k2q[i]!), v3 = qd.map((val, i) => val + 0.5 * dt * k2v[i]!);
      const k3q = v3.slice(), k3v = new Float64Array(5); ev(q3, v3, k3v);
      const q4 = q.map((val, i) => val + dt * k3q[i]!), v4 = qd.map((val, i) => val + dt * k3v[i]!);
      const k4q = v4.slice(), k4v = new Float64Array(5); ev(q4, v4, k4v);
      for (let i = 0; i < 5; i += 1) {
        q[i] = q[i]! + (dt / 6) * (k1q[i]! + 2 * k2q[i]! + 2 * k3q[i]! + k4q[i]!);
        qd[i] = qd[i]! + (dt / 6) * (k1v[i]! + 2 * k2v[i]! + 2 * k3v[i]! + k4v[i]!);
      }
    }
    expect(Math.abs(rHam.mechanicalEnergy(q, qd) - e0) / e0).toBeLessThan(1e-7);

    // D1 excite eta_1 en gardant le moment rigide identique
    const rConc = new CoupledFlexibleRocket(DEFAULT_FLEX_PARAMS, { aeroEnabled: true, sloshEnabled: false, distributedAeroFlex: false });
    const rDist = new CoupledFlexibleRocket(DEFAULT_FLEX_PARAMS, { aeroEnabled: true, sloshEnabled: false, distributedAeroFlex: true });
    const z0 = new Float64Array(5), accC = new Float64Array(5), accD = new Float64Array(5);
    rConc.accelerations(z0, 0, z0, 0, 0, 0, 10.0, 0, accC);
    rDist.accelerations(z0, 0, z0, 0, 0, 0, 10.0, 0, accD);
    expect(Math.abs(accC[1]! - accD[1]!) / Math.abs(accC[1]!)).toBeLessThan(1e-9);
    expect(Math.abs(accC[3]!)).toBeLessThan(1e-12);
    expect(Math.abs(accD[3]!)).toBeGreaterThan(10.0);

    // Tail-Wags-Dog : zéros exacts force & moment
    const rTwd = new CoupledFlexibleRocket(DEFAULT_FLEX_PARAMS, { aeroEnabled: false, sloshEnabled: false });
    const aF = new Float64Array(5), aM = new Float64Array(5);
    rTwd.accelerations(z0, 0, z0, 0, 1.0, -rTwd.omegaTwdForce * rTwd.omegaTwdForce, 0, 0, aF);
    rTwd.accelerations(z0, 0, z0, 0, 1.0, -rTwd.omegaTwdMoment * rTwd.omegaTwdMoment, 0, 0, aM);
    expect(Math.abs(aF[0]!)).toBeLessThan(1e-12);
    expect(Math.abs(aM[1]!)).toBeLessThan(1e-12);

    // Ballottement JSR 2021 + Miles
    const sl = computeCylindricalSloshMode({
      radiusM: 0.8,
      fillHeightM: 2.4,
      liquidMassKg: 6000,
      aAxialMS2: 15.0,
      baffleWidthM: 0.08,
      baffleDepthM: 0.08,
      waveAmpM: 0.06,
      milesPrefactor: 2.83,
    });
    const xi1 = 1.841183781340659;
    const wAna = Math.sqrt(((15.0 * xi1) / 0.8) * Math.tanh((xi1 * 2.4) / 0.8));
    expect(Math.abs(sl.omegaRadS - wAna)).toBeLessThan(1e-12);
    expect(sl.zetaMiles).toBeGreaterThan(0.02);
  });

  it('12, 13, 14 & 15. EMA Strang O(h^2), creux de poussée, BiquadNotch analytique et IMU modal', () => {
    // EMA 5e ordre : ordre 2 asymptotique de Strang + saturations ±8° / 95 A
    const ema = new EmaActuator5thOrder(DEFAULT_EMA_PARAMS);
    const runStrang = (h: number, cmdDeg: number, tEnd: number) => {
      const x = new Float64Array(5);
      const n = Math.round(tEnd / h);
      let maxI = 0.0;
      for (let i = 0; i < n; i += 1) {
        ema.stepStrang(x, 0, cmdDeg * DEG_TO_RAD, h);
        maxI = Math.max(maxI, Math.abs(x[4]!));
      }
      return { betaDeg: x[0]! * RAD_TO_DEG, maxI };
    };
    const ref = runStrang(0.00001, 0.2, 0.05);
    const e2 = Math.abs(runStrang(0.0004, 0.2, 0.05).betaDeg - ref.betaDeg);
    const e1 = Math.abs(runStrang(0.0002, 0.2, 0.05).betaDeg - ref.betaDeg);
    expect(Math.log2(e2 / Math.max(e1, 1e-15))).toBeGreaterThan(1.9);
    const sat = runStrang(0.001, 15.0, 0.5);
    expect(Math.abs(sat.betaDeg - 8.0)).toBeLessThan(0.05);
    expect(sat.maxI).toBeLessThanOrEqual(95.5);

    // Creux de poussée
    const ctrl = new GravityTurnController({ kp: 1.0, kd: 0.6, qBucketStartPa: 20_000, qLimitPa: 30_000, throttleMin: 0.6, tBucketEndS: 75 });
    expect(ctrl.computeThrottle(30, 25_000)).toBeCloseTo(0.8, 12);

    // BiquadNotch : |H(f0)| = zetaNum / zetaDen exact
    const f0 = 3.6;
    const zN = 0.02;
    const zD = 0.8;
    const nf = new BiquadNotchFilter(f0, zN, zD);
    const dt = 0.0005;
    let z1 = 0.0, z2 = 0.0, maxY = 0.0;
    const dz = new Float64Array(2);
    const w = 2.0 * Math.PI * f0;
    const nSteps = Math.round(5.0 / dt);
    for (let i = 0; i < nSteps; i += 1) {
      const t = i * dt;
      const yOut = nf.rhsAndOutput(z1, z2, Math.sin(w * t), dz);
      const k10 = dz[0]!, k11 = dz[1]!;
      const uM = Math.sin(w * (t + 0.5 * dt));
      nf.rhsAndOutput(z1 + 0.5 * dt * k10, z2 + 0.5 * dt * k11, uM, dz);
      const k20 = dz[0]!, k21 = dz[1]!;
      nf.rhsAndOutput(z1 + 0.5 * dt * k20, z2 + 0.5 * dt * k21, uM, dz);
      const k30 = dz[0]!, k31 = dz[1]!;
      nf.rhsAndOutput(z1 + dt * k30, z2 + dt * k31, Math.sin(w * (t + dt)), dz);
      const k40 = dz[0]!, k41 = dz[1]!;
      z1 += (dt / 6) * (k10 + 2 * k20 + 2 * k30 + k40);
      z2 += (dt / 6) * (k11 + 2 * k21 + 2 * k31 + k41);
      if (i > nSteps * 0.75) maxY = Math.max(maxY, Math.abs(yOut));
    }
    expect(Math.abs(maxY - zN / zD)).toBeLessThan(0.002);

    // IMU modal : instable sans notch, stable avec notch
    const rFlex = new CoupledFlexibleRocket(DEFAULT_FLEX_PARAMS, { aeroEnabled: true, dampingEnabled: true, sloshEnabled: true });
    const gains = { kp: 0.92, kd: 0.67, notchF0Hz: 3.6, notchZetaNum: 0.02, notchZetaDen: 1.0 };
    expect(evaluateExactMargins17(rFlex, ema, gains, false).stable).toBe(false);
    expect(evaluateExactMargins17(rFlex, ema, gains, true).stable).toBe(true);
  });

  it('16, 17, 18 & 19. pas-de-tir (équilibre + lâcher asynchrone), 9-états sans singularité λ=0 et C4', () => {
    const pad = new PadHoldDownSystem(DEFAULT_PAD_PARAMS);
    const zEq = pad.staticEquilibriumZ();
    const reac = { fZ: 0, fY: 0, mTheta: 0, qEta: 0, nClamped: 4 };
    pad.computeReactions(0, zEq, 0, 0, 0, 0, 0, 0, 0, reac);
    expect(Math.abs(reac.fZ - DEFAULT_PAD_PARAMS.massKg * G0)).toBeLessThan(1e-6);

    const simSync = simulatePadLiftoffTwang({ ...DEFAULT_PAD_PARAMS, releaseTimesS: [1.6, 1.6, 1.6, 1.6], thrustOffsetM: 0, dgsCryoPreloadN: [0, 0, 0, 0], umbilicalBuzzN: 0 });
    const simAsync = simulatePadLiftoffTwang({ ...DEFAULT_PAD_PARAMS, releaseTimesS: [1.68, 1.6, 1.6, 1.6], thrustOffsetM: 0, dgsCryoPreloadN: [0, 0, 0, 0], umbilicalBuzzN: 0 });
    expect(Math.max(...simSync.thetaDeg.map(Math.abs))).toBeLessThan(1e-9);
    expect(Math.max(...simAsync.thetaDeg.map(Math.abs))).toBeGreaterThan(0.2);

    const ema = new EmaActuator5thOrder(DEFAULT_EMA_PARAMS);
    const padStab = evaluatePadLinearStability(DEFAULT_PAD_PARAMS, ema, {
      thrustN: 245_000,
      lGimbalM: 7.0,
      psiImuTwang: 0.002,
      kp: 1.5,
      kd: 1.1,
      notch: { f0Hz: 2.8, zetaNum: 0.02, zetaDen: 1.0 },
    });
    expect(padStab.stable).toBe(true);
    expect(padStab.delayMarginMs).toBeGreaterThan(50.0);

    const rFlex = new CoupledFlexibleRocket(DEFAULT_FLEX_PARAMS, { aeroEnabled: true, dampingEnabled: true, sloshEnabled: true });
    const gains = { kp: 0.92, kd: 0.67, notchF0Hz: 3.6, notchZetaNum: 0.02, notchZetaDen: 1.0 };
    const c4 = runConcordanceC4(rFlex, gains, DEFAULT_EMA_PARAMS);
    expect(c4.allAgreed).toBe(true);
    const plant = linearizePlant15(rFlex, ema);
    const a14 = plant.aP.slice(1).map((r) => r.slice(1));
    const frf = evaluateOpenLoopFrfDirect(a14, plant.bP.slice(1), plant.cP[0].slice(1), plant.cP[1].slice(1), gains, 2 * Math.PI * 3.6, true);
    expect(20 * Math.log10(Math.hypot(frf.re, frf.im))).toBeLessThan(-15.0);
  });

  it('20, 21 & 22. retour Falcon 9 : rétropropulsion A/B, grid fins transsoniques, BC convexes exactes et kMass', () => {
    const spec = vehF9.firstStageReturn!;
    expect(boosterRetroCd(0.5)).toBe(1.0);
    expect(boosterRetroCd(1.2)).toBeCloseTo(1.6, 12);
    expect(boosterRetroCd(3.0)).toBeCloseTo(1.35, 12);
    expect(gridFinEffectiveness(1.0, spec)).toBeCloseTo(0.55, 12);
    expect(gridFinEffectiveness(0.2, spec)).toBeGreaterThan(0.99);

    const rOn = simulateFullReturn(spec, new ConvexFreeTfGuidance({ lateralLeadS: 2.2 }), {
      enableRetroScreening: true,
      enableGridFinTransonicLoss: true,
      windHorizontalMS: 12.0,
    });
    const rNoRetro = simulateFullReturn(spec, new ConvexFreeTfGuidance({ lateralLeadS: 2.2 }), {
      enableRetroScreening: false,
      enableGridFinTransonicLoss: true,
      windHorizontalMS: 12.0,
    });
    const rNoGfLoss = simulateFullReturn(spec, new ConvexFreeTfGuidance({ lateralLeadS: 2.2 }), {
      enableRetroScreening: true,
      enableGridFinTransonicLoss: false,
      windHorizontalMS: 12.0,
    });
    expect(rOn.propellantUsedKg - rNoRetro.propellantUsedKg).toBeGreaterThan(20.0);
    expect(Math.abs(rOn.xContactM - rNoGfLoss.xContactM)).toBeGreaterThan(0.01);

    // Conditions aux limites analytiques exactes du profil convexe u(t) = c0 + c1*t
    const x0 = 120, z0 = 900, vx0 = -25, vz0 = -160, tf = 11.5;
    const ev = evaluateConvexProfileForTf(x0, z0, vx0, vz0, 16.0, 29.0, 32 * DEG_TO_RAD, 0.0, 0.0, tf, 12, 2.5);
    const c1z = (12.0 * z0) / tf ** 3 + (6.0 * vz0) / tf ** 2;
    const vzTf = vz0 + (ev.uz0 - G0) * tf + 0.5 * c1z * tf * tf;
    const zTf = z0 + vz0 * tf + 0.5 * (ev.uz0 - G0) * tf * tf + (1.0 / 6.0) * c1z * tf * tf * tf;
    expect(Math.abs(zTf)).toBeLessThan(1e-11);
    expect(Math.abs(vzTf)).toBeLessThan(1e-11);

    // A/B estimateur de masse kMass sous +10 % masse et -5 % poussée
    const estOn = simulateLandingBurn(spec, new ConvexFreeTfGuidance({ lateralLeadS: 2.2 }), {
      x0M: 120,
      vx0MS: -20,
      massErrorFrac: 0.1,
      thrustErrorFrac: -0.05,
      enableMassEstimator: true,
      recordTrace: true,
    });
    const estOff = simulateLandingBurn(spec, new ConvexFreeTfGuidance({ lateralLeadS: 2.2 }), {
      x0M: 120,
      vx0MS: -20,
      massErrorFrac: 0.1,
      thrustErrorFrac: -0.05,
      enableMassEstimator: false,
    });
    expect(estOn.outcome).toBe('pose');
    expect(estOff.outcome).toBe('ecrase');
    const kFinal = estOn.trace![estOn.trace!.length - 1]!.kMass;
    expect(Math.abs(kFinal - (1.0 + 0.1) / (1.0 - 0.05))).toBeLessThan(0.02);
  });
});
