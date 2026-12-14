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

describe('Noyau N1 — Preuve 1 : audit du graphe de couplage', () => {
  it('ne présente aucune sortie orpheline, double source ni incohérence unité/repère', () => {
    const kernel = new RocketKernel();
    const report = auditInterfaceGraph(
      kernel.getInterfaceManifest(),
      KERNEL_N1_EXTERNAL_INPUTS,
      KERNEL_N1_EXTERNAL_OUTPUTS,
    );
    expect(report.issues).toEqual([]);
    expect(report.ok).toBe(true);
    expect(report.subsystemsCount).toBe(7);
  });
});

describe('Noyau N1 — Preuve 2 : signes cause -> effet et invariants géodésiques', () => {
  it('aller-retour géodésique WGS-84 précis à mieux que 1e-8 m et J2 plus fort aux pôles', () => {
    const ecef = new Float64Array(3);
    const geo = { latRad: 0, lonRad: 0, altM: 0 };
    for (const [latDeg, lonDeg, altM] of [
      [0, 0, 0],
      [28.5, -80.6, 12_345.6],
      [-45.2, 132.7, 50_000],
      [89.9, 10.0, 1_000],
    ] as const) {
      geodeticToEcef(latDeg * DEG_TO_RAD, lonDeg * DEG_TO_RAD, altM, ecef);
      ecefToGeodetic(ecef[0]!, ecef[1]!, ecef[2]!, geo);
      expect(Math.abs(geo.latRad / DEG_TO_RAD - latDeg)).toBeLessThan(1e-11);
      expect(Math.abs(geo.lonRad / DEG_TO_RAD - lonDeg)).toBeLessThan(1e-11);
      expect(Math.abs(geo.altM - altM)).toBeLessThan(1e-8);
    }

    const gEq = new Float64Array(3);
    const gPole = new Float64Array(3);
    geodeticToEcef(0, 0, 0, ecef);
    gravityJ2Eci(ecef[0]!, ecef[1]!, ecef[2]!, gEq);
    geodeticToEcef(90 * DEG_TO_RAD, 0, 0, ecef);
    gravityJ2Eci(ecef[0]!, ecef[1]!, ecef[2]!, gPole);
    const normEq = Math.hypot(gEq[0]!, gEq[1]!, gEq[2]!);
    const normPole = Math.hypot(gPole[0]!, gPole[1]!, gPole[2]!);
    expect(normPole).toBeGreaterThan(normEq);
    expect(normEq).toBeCloseTo(9.814, 2);
  });

  it('Jet Damping d’Eke freine tangage/lacet et ne produit aucun artefact en roulis', () => {
    const mJet = new Float64Array(3);
    jetDampingTorqueBody(0.5, -0.3, 100.0, 7.0, 0.33, -1500.0, mJet);
    expect(mJet[0]).toBe(0.0);
    expect(mJet[1]).toBeLessThan(0.0); // opposé à omegaY > 0
    expect(mJet[2]).toBeGreaterThan(0.0); // opposé à omegaZ < 0
  });

  it('braquage TVC beta_pitch > 0 produit un couple de tangage négatif (redresse theta > 0)', () => {
    const { veh, prop } = loadGenerique();
    const fixedBeta: GncController = {
      name: 'fixed-beta',
      reset() {},
      compute(_obs: GncObservation, out: GncCommand) {
        out.betaPitchRad = 2.0 * DEG_TO_RAD;
        out.betaYawRad = 0.0;
        out.throttle = 1.0;
      },
    };
    const kernel = new RocketKernel();
    const sc: ScenarioSpec = {
      id: 'sign-tvc',
      title: 'Signe TVC',
      initial: { latDeg: 28.5, lonDeg: -80.6, altM: 0, azimuthDeg: 90, pitchDeg: 90 },
      flags: { ...DEFAULT_N1_FLAGS, atmosphere: false, jetDamping: false },
      propulsionMode: 'steady_only',
      dtInternalS: 0.005,
      prngSeed: 1,
    };
    kernel.reset(veh, sc, fixedBeta, prop);
    const v = kernel.step_frame(0.1);
    expect(v.state[STATE_INDEX.OMEGA_Y]!).toBeLessThan(0.0);
  });

  it('corps nu Jorgensen (CP devant CG) instable sans TVC et stabilisé avec TVC', () => {
    const { veh, prop } = loadGenerique();
    const jorg = { cN: 0, cM: 0, xAcM: 0, armCpAheadCgM: 0 };
    jorgensenNormalAndMoment(1e-4, veh, jorg);
    expect(jorg.armCpAheadCgM).toBeGreaterThan(5.0); // CP loin devant le CG (~8,4 m)

    const baseSc: ScenarioSpec = {
      id: 'stability-body',
      title: 'Stabilité corps nu',
      initial: {
        latDeg: 28.5,
        lonDeg: -80.6,
        altM: 0,
        azimuthDeg: 90,
        pitchDeg: 88.0, // perturbation 2°
      },
      flags: { ...DEFAULT_N1_FLAGS, aeroModel: 'jorgensen' },
      propulsionMode: 'steady_only',
      dtInternalS: 0.01,
      prngSeed: 1,
    };

    const kUncontrolled = new RocketKernel();
    kUncontrolled.reset(veh, baseSc, new NullController(), prop);
    let maxTiltUncontrolled = 0;
    for (let i = 0; i < 40; i += 1) {
      const v = kUncontrolled.step_frame(1.0);
      maxTiltUncontrolled = Math.max(maxTiltUncontrolled, Math.abs(90.0 - v.diag[DIAG_INDEX.THETA_DEG]!));
    }
    expect(maxTiltUncontrolled).toBeGreaterThan(20.0); // bascule sans TVC

    const kControlled = new RocketKernel();
    kControlled.reset(veh, baseSc, new AttitudeHoldController({ kp: 1.2, kd: 0.8 }), prop);
    let finalTiltControlled = 0;
    for (let i = 0; i < 40; i += 1) {
      const v = kControlled.step_frame(1.0);
      finalTiltControlled = Math.abs(90.0 - v.diag[DIAG_INDEX.THETA_DEG]!);
    }
    expect(finalTiltControlled).toBeLessThan(1.0); // tenu droit avec TVC
  });
});

describe('Noyau N1 — Preuve 3 : invariants (Tsiolkovski, masse, déterminisme)', () => {
  it('retrouve exactement la masse consommée et est déterministe bit-à-bit', () => {
    const { veh, prop } = loadGenerique();
    const sc: ScenarioSpec = {
      id: 'mass-inv',
      title: 'Invariant masse',
      initial: { latDeg: 28.5, lonDeg: -80.6, altM: 0, azimuthDeg: 90, pitchDeg: 90 },
      flags: { ...DEFAULT_N1_FLAGS, atmosphere: false },
      propulsionMode: 'steady_only',
      dtInternalS: 0.01,
      prngSeed: 42,
    };
    const k1 = new RocketKernel();
    k1.reset(veh, sc, new NullController(), prop);
    const v1 = k1.step_frame(20.0);
    const expectedMass = veh.mass.m0Kg - prop.steadyState.mdotSsKgS * 20.0;
    expect(Math.abs(v1.state[STATE_INDEX.MASS]! - expectedMass)).toBeLessThan(1e-9);
    expect(v1.maxQuatNormErr).toBeLessThan(1e-12);

    // Déterminisme bit-à-bit
    const k2 = new RocketKernel();
    k2.reset(veh, sc, new NullController(), prop);
    const v2 = k2.step_frame(20.0);
    for (let i = 0; i < v1.state.length; i += 1) {
      expect(v2.state[i]).toBe(v1.state[i]);
    }
  });
});

describe('Noyau N1 — Validation contre NASA Atmos 06 (officiel) et Oracle Python S1–S3', () => {
  it('valide la sphère 6-DOF contre l’enveloppe officielle des 6 simulateurs NASA Atmos 06', () => {
    const nasa06: NasaEnvelopeFile = JSON.parse(
      fs.readFileSync(path.join(REPO_ROOT, 'data/reference/nasa/atmos_06_envelope.json'), 'utf-8'),
    );
    const kernel = new RocketKernel();
    const sc: ScenarioSpec = {
      id: 'NASA_Atmos_06',
      title: nasa06.title,
      initial: { latDeg: 0.0, lonDeg: 0.0, altM: 9144.0, azimuthDeg: 90.0, pitchDeg: 90.0 },
      flags: {
        ...DEFAULT_N1_FLAGS,
        jetDamping: false,
        aeroModel: 'constant_cd',
        transonicDragBump: false,
      },
      propulsionMode: 'none',
      dtInternalS: 0.02,
      prngSeed: 2026,
    };

    let view = kernel.reset(makeSphereVehicle(), sc, new NullController());
    const altSim: number[] = [view.diag[DIAG_INDEX.ALT_M]!];
    const vdSim: number[] = [view.diag[DIAG_INDEX.V_NED_D]!];
    const veSim: number[] = [view.diag[DIAG_INDEX.V_NED_E]!];
    for (let i = 1; i < nasa06.envelope_series.length; i += 1) {
      const dt = nasa06.envelope_series[i]!.t_s - nasa06.envelope_series[i - 1]!.t_s;
      view = kernel.step_frame(dt);
      altSim.push(view.diag[DIAG_INDEX.ALT_M]!);
      vdSim.push(view.diag[DIAG_INDEX.V_NED_D]!);
      veSim.push(view.diag[DIAG_INDEX.V_NED_E]!);
    }

    const altChk = checkSeriesAgainstNasaEnvelope(altSim, nasa06.envelope_series, 'alt_m');
    const vdChk = checkSeriesAgainstNasaEnvelope(vdSim, nasa06.envelope_series, 'v_ned_d_m_s');
    const veChk = checkSeriesAgainstNasaEnvelope(veSim, nasa06.envelope_series, 'v_ned_e_m_s');

    // Enveloppe NASA Atmos 06 (6 outils : dispersion réelle 0,273 m sur alt, 0,043 m/s sur vD)
    expect(altChk.maxAbsVsMean).toBeLessThan(0.5);
    expect(vdChk.maxAbsVsMean).toBeLessThan(0.1);
    expect(veChk.maxAbsVsMean).toBeLessThan(0.005);
    expect(view.maxQuatNormErr).toBeLessThan(1e-12);
  });

  it('reproduit S1 (oracle Python) dans les tolérances (< 1 mm alt, < 1e-4 m/s vit)', () => {
    const csv = parseNumericCsv(
      fs.readFileSync(path.join(REPO_ROOT, 'data/reference/s1_coriolis_sphere.csv'), 'utf-8'),
    );
    const kernel = new RocketKernel();
    const sc: ScenarioSpec = {
      id: 'S1',
      title: 'S1 Oracle',
      initial: { latDeg: 0.0, lonDeg: 0.0, altM: 9144.0, azimuthDeg: 90.0, pitchDeg: 90.0 },
      flags: {
        ...DEFAULT_N1_FLAGS,
        jetDamping: false,
        aeroModel: 'constant_cd',
        transonicDragBump: true,
      },
      propulsionMode: 'none',
      dtInternalS: 0.02,
      prngSeed: 2026,
    };

    let view = kernel.reset(makeSphereVehicle(), sc, new NullController());
    const times: number[] = [0.0];
    const alt: number[] = [view.diag[DIAG_INDEX.ALT_M]!];
    const vd: number[] = [view.diag[DIAG_INDEX.V_NED_D]!];
    for (let i = 1; i < csv.rows.length; i += 1) {
      view = kernel.step_frame(csv.rows[i]!['t_s']! - csv.rows[i - 1]!['t_s']!);
      times.push(view.t);
      alt.push(view.diag[DIAG_INDEX.ALT_M]!);
      vd.push(view.diag[DIAG_INDEX.V_NED_D]!);
    }

    const altErr = computeSeriesError(times, alt, csv.rows.map((r) => r['alt_m']!));
    const vdErr = computeSeriesError(times, vd, csv.rows.map((r) => r['v_ned_d']!));
    expect(altErr.maxAbsError).toBeLessThan(1e-3);
    expect(vdErr.maxAbsError).toBeLessThan(1e-4);
    expect(view.maxQuatNormErr).toBeLessThan(1e-12);
  });

  it('reproduit S3 (table moteur 0D) à mieux que 0,1 % sur impulsion et masse brûlée', () => {
    const { prop } = loadGenerique();
    const s3Meta = JSON.parse(
      fs.readFileSync(path.join(REPO_ROOT, 'data/reference/s3_engine_0d_startup.json'), 'utf-8'),
    );
    const model = new PropulsionTableModel(prop);
    const inv = model.integrateStartupInvariants(8.0, 0.005);
    const impRel =
      Math.abs(inv.totalImpulseSlNs - s3Meta.invariants.total_impulse_sl_n_s) /
      s3Meta.invariants.total_impulse_sl_n_s;
    const massRel =
      Math.abs(inv.burnedMassKg - s3Meta.invariants.burned_mass_kg) /
      s3Meta.invariants.burned_mass_kg;
    expect(impRel).toBeLessThan(1e-3);
    expect(massRel).toBeLessThan(1e-3);
  });

  it('reproduit S2 (ascension N2 virage gravitaire + creux + Jorgensen) dans les tolérances', () => {
    const { veh, prop } = loadGenerique();
    const csv = parseNumericCsv(
      fs.readFileSync(path.join(REPO_ROOT, 'data/reference/s2_ascent_n2.csv'), 'utf-8'),
    );
    const kernel = new RocketKernel();
    const sc: ScenarioSpec = {
      id: 'S2',
      title: 'Ascension N2',
      initial: { latDeg: 28.5, lonDeg: -80.6, altM: 0.0, azimuthDeg: 90.0, pitchDeg: 90.0 },
      flags: { ...DEFAULT_N1_FLAGS, aeroModel: 'jorgensen', transonicDragBump: true },
      propulsionMode: 'steady_only',
      dtInternalS: 0.01,
      prngSeed: 2026,
    };

    let view = kernel.reset(veh, sc, createProgrammeN2Controller(0.92, 0.67), prop);
    const times: number[] = [0.0];
    const alt: number[] = [view.diag[DIAG_INDEX.ALT_M]!];
    const mass: number[] = [view.state[STATE_INDEX.MASS]!];
    let maxQSim = view.diag[DIAG_INDEX.Q_DYN_PA]!;
    for (let i = 1; i < csv.rows.length; i += 1) {
      view = kernel.step_frame(csv.rows[i]!['t_s']! - csv.rows[i - 1]!['t_s']!);
      times.push(view.t);
      alt.push(view.diag[DIAG_INDEX.ALT_M]!);
      mass.push(view.state[STATE_INDEX.MASS]!);
      if (view.diag[DIAG_INDEX.Q_DYN_PA]! > maxQSim) {
        maxQSim = view.diag[DIAG_INDEX.Q_DYN_PA]!;
      }
    }

    const altErr = computeSeriesError(times, alt, csv.rows.map((r) => r['alt_m']!), 100.0);
    const massErr = computeSeriesError(times, mass, csv.rows.map((r) => r['mass_kg']!));
    const maxQRef = Math.max(...csv.rows.map((r) => r['q_dyn_pa']!));

    expect(altErr.maxRelError).toBeLessThan(1e-4);
    expect(massErr.maxAbsError).toBeLessThan(1e-2);
    expect(Math.abs(maxQSim - maxQRef)).toBeLessThan(50.0);
    expect(view.maxQuatNormErr).toBeLessThan(1e-12);
  });

  it('prouve la convergence d’ordre 4 de RK4 en raffinant le pas interne', () => {
    const sphere = makeSphereVehicle();
    const runWithDt = (dt: number) => {
      const k = new RocketKernel();
      k.reset(
        sphere,
        {
          id: 'conv',
          title: 'Convergence',
          initial: { latDeg: 0, lonDeg: 0, altM: 9144, azimuthDeg: 90, pitchDeg: 90 },
          flags: { ...DEFAULT_N1_FLAGS, jetDamping: false, aeroModel: 'constant_cd', transonicDragBump: false },
          propulsionMode: 'none',
          dtInternalS: dt,
          prngSeed: 1,
        },
        new NullController(),
      );
      return k.step_frame(20.0).diag[DIAG_INDEX.ALT_M]!;
    };
    const altRef = runWithDt(0.005);
    const e1 = Math.abs(runWithDt(0.2) - altRef);
    const e2 = Math.abs(runWithDt(0.1) - altRef);
    const order = Math.log2(e1 / e2);
    expect(order).toBeGreaterThan(3.8);
  });
});
