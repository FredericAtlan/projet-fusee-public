import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_N1_FLAGS,
  DIAG_INDEX,
  G0,
  RAD_TO_DEG,
  STATE_INDEX,
  WGS84_MU,
  WGS84_RE,
  parseVehicleSpec,
  type ScenarioSpec,
} from '@projetfusee/specs';
import {
  CoupledFlexibleRocket,
  DEFAULT_EMA_PARAMS,
  DEFAULT_FLEX_PARAMS,
  EmaActuator5thOrder,
  RocketKernel,
  WindField3D,
  buildFalcon9AscentPropulsionTable,
  computeDynamicCgM,
  computeOsculatingOrbit,
  transonicCpShiftM,
  tsiolkovskyDeltaV,
  type OrbitalElementsOut,
} from '@projetfusee/kernel';
import { GravityTurnController, NullController } from '@projetfusee/gnc';
import {
  DEFAULT_FALCON9_ASCENT_PARAMS,
  DEFAULT_FALCON9_LANDING_CONVEX_PARAMS,
  DEFAULT_RETURN_PHYSICS_FLAGS,
  PRESET_PHYSICS_N1,
  PRESET_PHYSICS_N3,
  computeNicholsExclusionTemplate,
  evaluateClosedLoopSpectrum17,
  runAscentMonteCarlo3D,
  runLandingMonteCarloBarge,
} from '../src/index.js';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const falcon9 = parseVehicleSpec(
  JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'data/vehicles/falcon9.json'), 'utf-8')),
);
const propF9 = buildFalcon9AscentPropulsionTable(falcon9);

describe('Packs A1–C — Physique avancée Niveau 3 & Couplages 6-DOF', () => {
  it('Pack A1 : vérifie l’identité exacte Tsiolkovski + bilan ΔV en vide et l’orbite osculatrice Képlérienne', () => {
    // 1. Orbite circulaire exacte à 400 km, inclinaison 28,6°
    const rCirc = WGS84_RE + 400_000;
    const vCirc = Math.sqrt(WGS84_MU / rCirc);
    const incRad = (28.6 * Math.PI) / 180;
    const orb: OrbitalElementsOut = {
      specificEnergyJKg: 0,
      angularMomentumM2S: 0,
      semiMajorAxisM: 0,
      eccentricity: 0,
      apogeeAltM: 0,
      perigeeAltM: 0,
      inclinationDeg: 0,
    };
    computeOsculatingOrbit(rCirc, 0, 0, 0, vCirc * Math.cos(incRad), vCirc * Math.sin(incRad), orb);
    expect(orb.eccentricity).toBeLessThan(1e-12);
    expect(orb.apogeeAltM / 1000).toBeCloseTo(400.0, 6);
    expect(orb.perigeeAltM / 1000).toBeCloseTo(400.0, 6);
    expect(orb.inclinationDeg).toBeCloseTo(28.6, 6);

    // 2. Montée verticale dans le vide sans rotation : identité exacte Tsiolkovski & ΔV_net
    const kernel = new RocketKernel();
    const scenVac: ScenarioSpec = {
      id: 'A1_VAC_VERTICAL',
      title: 'Montée verticale vide',
      initial: { latDeg: 0, lonDeg: 0, altM: 0, azimuthDeg: 90, pitchDeg: 90 },
      flags: {
        ...DEFAULT_N1_FLAGS,
        earthJ2: false,
        earthRotation: false,
        atmosphere: false,
      },
      propulsionMode: 'steady_only',
      dtInternalS: 0.02,
      prngSeed: 1,
    };
    let v = kernel.reset(falcon9, scenVac, new NullController(), propF9);
    for (let i = 0; i < 400; i += 1) {
      v = kernel.step_frame(0.2); // 80 s de combustion vide
    }
    const mFinal = v.state[STATE_INDEX.MASS]!;
    const ispVac = propF9.steadyState.thrustVacSsN / (propF9.steadyState.mdotSsKgS * G0);
    const dvTsiolkovsky = tsiolkovskyDeltaV(ispVac, falcon9.mass.m0Kg, mFinal, G0);

    const dvIdeal = v.diag[DIAG_INDEX.DV_IDEAL_M_S]!;
    const dvGrav = v.diag[DIAG_INDEX.DV_GRAV_LOSS_M_S]!;
    const dvDrag = v.diag[DIAG_INDEX.DV_DRAG_LOSS_M_S]!;
    const dvSteer = v.diag[DIAG_INDEX.DV_STEER_LOSS_M_S]!;
    const vEciMag = Math.hypot(
      v.state[STATE_INDEX.V_ECI_X]!,
      v.state[STATE_INDEX.V_ECI_Y]!,
      v.state[STATE_INDEX.V_ECI_Z]!,
    );

    expect(Math.abs(dvIdeal - dvTsiolkovsky)).toBeLessThan(0.2);
    expect(dvDrag).toBeCloseTo(0.0, 8);
    expect(dvSteer).toBeLessThan(0.05);
    expect(Math.abs(vEciMag - (dvIdeal - dvGrav - dvDrag - dvSteer))).toBeLessThan(0.5);
    expect(v.diag[DIAG_INDEX.APOGEE_KM]!).toBeGreaterThan(150);
  });

  it('Pack A2 : vérifie migration continue x_CG(m), saut transsonique x_CP(M) et Jet-Stream 3D tournant à 12 km', () => {
    const cgFull = computeDynamicCgM(falcon9.mass.m0Kg, falcon9);
    const cgMid = computeDynamicCgM(0.5 * (falcon9.mass.m0Kg + falcon9.mass.mDryKg), falcon9);
    const cgDry = computeDynamicCgM(falcon9.mass.mDryKg, falcon9);
    expect(cgFull).toBeCloseTo(falcon9.geometry.xCgFromNoseM, 9);
    expect(cgMid).toBeLessThan(cgFull);
    expect(cgDry).toBeLessThan(cgMid);

    // Saut transsonique du CP vers l'avant centré autour de Mach 1,05
    const shiftSub = transonicCpShiftM(0.4, falcon9);
    const shiftTrans = transonicCpShiftM(1.05, falcon9);
    const shiftSup = transonicCpShiftM(2.6, falcon9);
    expect(shiftTrans).toBeGreaterThan(3.0);
    expect(shiftTrans).toBeGreaterThan(shiftSub * 10);
    expect(shiftTrans).toBeGreaterThan(shiftSup);

    // Jet-Stream 3D : pic à 12 km et rotation d'azimut (veer) avec l'altitude
    const wind = new WindField3D({
      meanSurfaceMS: 0.0,
      directionDeg: 0.0,
      jetStreamPeakMS: 32.0,
      jetStreamAltM: 12_000.0,
      jetStreamWidthM: 3_000.0,
      jetStreamDirDeg: 90.0,
      jetStreamVeerDegPerKm: 6.0,
    });
    const wLow = new Float64Array(3);
    const wJet = new Float64Array(3);
    const wHi = new Float64Array(3);
    const w9 = new Float64Array(3);
    const w15 = new Float64Array(3);
    wind.evaluateNed(0, 2_000, wLow);
    wind.evaluateNed(0, 12_000, wJet);
    wind.evaluateNed(0, 25_000, wHi);
    wind.evaluateNed(0, 9_000, w9);
    wind.evaluateNed(0, 15_000, w15);

    const magJet = Math.hypot(wJet[0]!, wJet[1]!);
    expect(magJet).toBeCloseTo(32.0, 4);
    expect(magJet).toBeGreaterThan(Math.hypot(wLow[0]!, wLow[1]!) * 5);
    expect(magJet).toBeGreaterThan(Math.hypot(wHi[0]!, wHi[1]!) * 10);
    const az9 = Math.atan2(w9[1]!, w9[0]!) * RAD_TO_DEG;
    const az15 = Math.atan2(w15[1]!, w15[0]!) * RAD_TO_DEG;
    expect(Math.abs(az15 - az9)).toBeCloseTo(36.0, 2);
  });

  it('Packs B1 & B2 : prouve le couplage 6-DOF Flexion+IMU+Notch, Slosh(a_ax) et Gain Scheduling μ_c(t)', () => {
    const base = DEFAULT_FALCON9_ASCENT_PARAMS;
    const runF9 = (
      flags: typeof PRESET_PHYSICS_N3,
      opts: { useNotch: boolean; authorityGainScheduling: boolean },
    ) => {
      const k = new RocketKernel();
      const c = new GravityTurnController({
        kp: base.kp,
        kd: base.kd,
        ki: base.ki ?? 0,
        betaMaxDeg: base.betaMaxDeg,
        tKickS: base.tKickS,
        kickDeg: base.kickDeg,
        kickDurationS: base.kickDurationS,
        azimuthDeg: 90,
        qBucketStartPa: base.qBucketStartPa,
        qLimitPa: base.qLimitPa,
        throttleMin: base.throttleMin,
        tBucketEndS: base.tBucketEndS,
        useNotch: opts.useNotch,
        notchF0Hz: base.notchF0Hz,
        notchZetaNum: base.notchZetaNum,
        notchZetaDen: base.notchZetaDen,
        authorityGainScheduling: opts.authorityGainScheduling,
      });
      let v = k.reset(
        falcon9,
        {
          id: 'B1_B2_TEST',
          title: 'Test couplage B1/B2',
          initial: { latDeg: 28.6, lonDeg: -80.6, altM: 0, azimuthDeg: 90, pitchDeg: 90 },
          flags,
          propulsionMode: 'steady_only',
          dtInternalS: 0.02,
          prngSeed: 2026,
        },
        c,
        propF9,
      );
      let maxAlphaDeg = 0;
      let maxTipM = 0;
      let sloshEarlyHz = 0;
      let sloshLateHz = 0;
      for (let i = 0; i < 600; i += 1) {
        v = k.step_frame(0.2);
        if (i === 25) sloshEarlyHz = v.diag[DIAG_INDEX.SLOSH_FREQ_HZ]!;
        if (i === 550) sloshLateHz = v.diag[DIAG_INDEX.SLOSH_FREQ_HZ]!;
        if (v.t > 5 && v.diag[DIAG_INDEX.Q_DYN_PA]! > 5_000) {
          maxAlphaDeg = Math.max(maxAlphaDeg, Math.abs(v.diag[DIAG_INDEX.ALPHA_RAD]! * RAD_TO_DEG));
        }
        maxTipM = Math.max(maxTipM, v.diag[DIAG_INDEX.FLEX_TIP_DEFLECTION_M]!);
      }
      return {
        altKm: v.diag[DIAG_INDEX.ALT_M]! / 1000,
        maxAlphaDeg,
        maxTipMm: maxTipM * 1000,
        sloshEarlyHz,
        sloshLateHz,
        dvGravLossMS: v.diag[DIAG_INDEX.DV_GRAV_LOSS_M_S]!,
        dvDragLossMS: v.diag[DIAG_INDEX.DV_DRAG_LOSS_M_S]!,
        dvSteerLossMS: v.diag[DIAG_INDEX.DV_STEER_LOSS_M_S]!,
      };
    };

    // 1. Sans filtre Notch, la flexion 3D + pente IMU crée une instabilité aéroélastique réelle
    const noNotch = runF9(
      { ...PRESET_PHYSICS_N1, flexBending3D: true, imuModalSlope: true },
      { useNotch: false, authorityGainScheduling: false },
    );
    // 2. Avec Notch seul (gains fixes) : trajectoire stabilisée mais flexion résiduelle forte en fin de vol
    const notchOnly = runF9(
      { ...PRESET_PHYSICS_N1, flexBending3D: true, imuModalSlope: true },
      { useNotch: true, authorityGainScheduling: false },
    );
    // 3. N3 complet avec Notch + Gain Scheduling par autorité μ_c(t) + Slosh + CG/CP
    const fullN3 = runF9(PRESET_PHYSICS_N3, { useNotch: true, authorityGainScheduling: true });

    expect(noNotch.maxAlphaDeg).toBeGreaterThan(30);
    expect(noNotch.maxTipMm).toBeGreaterThan(500);

    expect(notchOnly.altKm).toBeGreaterThan(45);
    expect(notchOnly.maxAlphaDeg).toBeLessThan(5);

    expect(fullN3.altKm).toBeGreaterThan(45);
    expect(fullN3.maxAlphaDeg).toBeLessThan(4);
    expect(fullN3.maxTipMm).toBeLessThan(25);
    expect(fullN3.maxTipMm).toBeLessThan(notchOnly.maxTipMm * 0.25);
    // Pertes ΔV atmosphériques projetées sur la vitesse relative Terre : gravité dominante (~1 km/s), traînée faible sur gros lanceur (~17 m/s), pilotage faible
    expect(fullN3.dvGravLossMS).toBeGreaterThan(800);
    expect(fullN3.dvDragLossMS).toBeGreaterThan(10);
    expect(fullN3.dvSteerLossMS).toBeLessThan(80);

    // La fréquence de ballottement ω_s ∝ sqrt(a_ax) augmente nettement entre T+5s et T+110s
    expect(fullN3.sloshEarlyHz).toBeGreaterThan(0.2);
    expect(fullN3.sloshLateHz).toBeGreaterThan(fullN3.sloshEarlyHz * 1.4);

    // Gabarit Nichols ±6 dB / ±30° + courbe phase déroulée
    const rocket = new CoupledFlexibleRocket(DEFAULT_FLEX_PARAMS, { distributedAeroFlex: true });
    const ema = new EmaActuator5thOrder(DEFAULT_EMA_PARAMS);
    const spec = evaluateClosedLoopSpectrum17(
      rocket,
      ema,
      { kp: 1.2, kd: 0.8, notchF0Hz: 3.85, notchZetaNum: 0.02, notchZetaDen: 1.0 },
      true,
      80,
    );
    const tpl = computeNicholsExclusionTemplate(6.0, 30.0);
    expect(spec.nichols.length).toBe(80);
    expect(tpl.criticalPhaseDeg).toBe(-180);
    expect(tpl.polygon.length).toBe(8);
  });

  it('Pack C : exécute le faisceau Monte Carlo 3D LHS (ascension & barge ASDS) de manière 100 % déterministe', () => {
    const repA = runAscentMonteCarlo3D(falcon9, propF9, PRESET_PHYSICS_N3, DEFAULT_FALCON9_ASCENT_PARAMS, {
      nRuns: 8,
      seed: 2026,
      tEndS: 140,
      dtSampleS: 4.0,
    });
    const repB = runAscentMonteCarlo3D(falcon9, propF9, PRESET_PHYSICS_N3, DEFAULT_FALCON9_ASCENT_PARAMS, {
      nRuns: 8,
      seed: 2026,
      tEndS: 140,
      dtSampleS: 4.0,
    });
    expect(repA.nRuns).toBe(8);
    expect(repA.meanApogeeKm).toBeGreaterThan(90);
    expect(repA.threeSigmaApogeeKm).toBeGreaterThan(0.5);
    expect(repA.meanApogeeKm).toBe(repB.meanApogeeKm);
    expect(repA.runs[0]!.points.length).toBeGreaterThan(10);

    const barge = runLandingMonteCarloBarge(
      falcon9.firstStageReturn!,
      DEFAULT_RETURN_PHYSICS_FLAGS,
      DEFAULT_FALCON9_LANDING_CONVEX_PARAMS,
      { nRuns: 10, seed: 2026 },
    );
    expect(barge.nRuns).toBe(10);
    expect(barge.successRate).toBeGreaterThanOrEqual(0.8);
    expect(Number.isFinite(barge.threeSigmaXM)).toBe(true);
  });
});
