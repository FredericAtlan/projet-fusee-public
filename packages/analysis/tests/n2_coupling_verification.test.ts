import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_N1_FLAGS,
  DIAG_INDEX,
  auditInterfaceGraph,
  parsePropulsionTableSpec,
  parseVehicleSpec,
  type ScenarioSpec,
} from '@projetfusee/specs';
import {
  CoupledFlexibleRocket,
  DEFAULT_EMA_PARAMS,
  DrydenLateralTurbulence,
  EmaActuator5thOrder,
  KERNEL_N2_EXTERNAL_INPUTS,
  KERNEL_N2_EXTERNAL_OUTPUTS,
  KERNEL_N2_SUBSYSTEM_MANIFESTS,
  RocketKernel,
  computeCylindricalSloshMode,
  deriveFlexParamsFromVehicle,
  derivePadParamsFromVehicle,
  simulateClosedLoopGust,
  simulatePadLiftoffTwang,
  type ClosedLoopGustGains,
} from '@projetfusee/kernel';
import { GravityTurnController } from '@projetfusee/gnc';
import {
  computeSeriesError,
  evaluateExactMargins17,
  evaluatePadLinearStability,
  parseNumericCsv,
  runConcordanceC4,
  runMonteCarloFlexMargins,
} from '@projetfusee/analysis';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');

function loadOracleN2() {
  const veh = parseVehicleSpec(
    JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'data/vehicles/generique.json'), 'utf-8')),
  );
  const prop = parsePropulsionTableSpec(
    JSON.parse(
      fs.readFileSync(path.join(REPO_ROOT, 'data/tables/propulsion_0d_generique.json'), 'utf-8'),
    ),
  );
  const gainsJson = JSON.parse(
    fs.readFileSync(path.join(REPO_ROOT, 'data/gnc/tvc_gains_generique.json'), 'utf-8'),
  );
  const fn2 = gainsJson.phases.vol_n2;
  const ptMaxQ = fn2.points_de_vol.find((p: { nom: string }) => p.nom === 'maxq');
  const gainsN2: ClosedLoopGustGains = {
    kp: fn2.kp,
    kd: fn2.kd,
    notchF0Hz: fn2.notch.f0_hz,
    notchZetaNum: fn2.notch.zeta_num,
    notchZetaDen: fn2.notch.zeta_den,
  };
  const flexMaxQ = deriveFlexParamsFromVehicle(veh, prop, {
    massKg: ptMaxQ.masse_kg,
    pAmbPa: ptMaxQ.p_amb_pa,
    qDynPa: ptMaxQ.q_pa,
    vAirMS: ptMaxQ.v_m_s,
    throttle: ptMaxQ.poussee_frac,
  });
  return { veh, prop, gainsJson, gainsN2, flexMaxQ };
}

describe('Couplage N2/N3 — Preuve 1 : graphe d’interfaces complet', () => {
  it('audite les 11 sous-systèmes couplés N2/N3 avec 0 anomalie', () => {
    const report = auditInterfaceGraph(
      KERNEL_N2_SUBSYSTEM_MANIFESTS,
      KERNEL_N2_EXTERNAL_INPUTS,
      KERNEL_N2_EXTERNAL_OUTPUTS,
    );
    expect(report.issues).toEqual([]);
    expect(report.ok).toBe(true);
    expect(report.subsystemsCount).toBe(11);
  });
});

describe('Couplage N2/N3 — Preuves 2 & 3 : physique, invariants et symétrie', () => {
  it('correction AIAA JSR 2021 reste cohérente à faible remplissage (h/R = 0.5) contrairement à SP-106', () => {
    const sl = computeCylindricalSloshMode({
      radiusM: 0.8,
      fillHeightM: 0.4,
      liquidMassKg: 800,
      aAxialMS2: 15.0,
      baffleWidthM: 0.08,
      baffleDepthM: 0.08,
      waveAmpM: 0.05,
    });
    // À h/R = 0.5 (< 2.24), AIAA 2021 place la masse vers ~h/2 (0.21 m) alors que SP-106 s'effondre (0.026 m)
    expect(sl.heightFromBottomAiaa2021M).toBeGreaterThan(0.18);
    expect(sl.heightFromBottomSp106SpringM).toBeLessThan(0.05);
    expect(sl.heightFromBottomAiaa2021M / sl.heightFromBottomSp106SpringM).toBeGreaterThan(5.0);
    expect(sl.zetaMiles).toBeGreaterThan(0.01);
  });

  it('conserve l’énergie mécanique du système couplé d’Orr sans amortissement, aéro ni force suiveuse', () => {
    const { flexMaxQ } = loadOracleN2();
    // thrustN = 0 : sans force suiveuse (non conservative par nature sur poutre fléchie), E est un invariant exact
    const rocket = new CoupledFlexibleRocket(
      { ...flexMaxQ, thrustN: 0.0 },
      { aeroEnabled: false, dampingEnabled: false, sloshEnabled: true },
    );
    const q = new Float64Array([0, 0.02, 0.05, 0.1, -0.04]);
    const qd = new Float64Array([0, 0.01, -0.02, 0.2, 0.1]);
    const e0 = rocket.mechanicalEnergy(q, qd);

    // Intégration RK4 libre sur 1 s
    const dt = 0.001;
    const k1q = new Float64Array(5);
    const k1v = new Float64Array(5);
    const k2q = new Float64Array(5);
    const k2v = new Float64Array(5);
    const k3q = new Float64Array(5);
    const k3v = new Float64Array(5);
    const k4q = new Float64Array(5);
    const k4v = new Float64Array(5);
    const tq = new Float64Array(5);
    const tv = new Float64Array(5);

    for (let s = 0; s < 1000; s += 1) {
      k1q.set(qd);
      rocket.accelerations(q, 0, qd, 0, 0, 0, 0, 0, k1v, 0);
      for (let i = 0; i < 5; i += 1) {
        tq[i] = q[i]! + 0.5 * dt * k1q[i]!;
        tv[i] = qd[i]! + 0.5 * dt * k1v[i]!;
      }
      k2q.set(tv);
      rocket.accelerations(tq, 0, tv, 0, 0, 0, 0, 0, k2v, 0);
      for (let i = 0; i < 5; i += 1) {
        tq[i] = q[i]! + 0.5 * dt * k2q[i]!;
        tv[i] = qd[i]! + 0.5 * dt * k2v[i]!;
      }
      k3q.set(tv);
      rocket.accelerations(tq, 0, tv, 0, 0, 0, 0, 0, k3v, 0);
      for (let i = 0; i < 5; i += 1) {
        tq[i] = q[i]! + dt * k3q[i]!;
        tv[i] = qd[i]! + dt * k3v[i]!;
      }
      k4q.set(tv);
      rocket.accelerations(tq, 0, tv, 0, 0, 0, 0, 0, k4v, 0);
      for (let i = 0; i < 5; i += 1) {
        q[i] = q[i]! + (dt / 6) * (k1q[i]! + 2 * k2q[i]! + 2 * k3q[i]! + k4q[i]!);
        qd[i] = qd[i]! + (dt / 6) * (k1v[i]! + 2 * k2v[i]! + 2 * k3v[i]! + k4v[i]!);
      }
    }
    const e1 = rocket.mechanicalEnergy(q, qd);
    expect(Math.abs(e1 - e0) / e0).toBeLessThan(1e-6);
  });

  it('Dryden normalisé Madden atteint une variance cohérente avec sigma^2', () => {
    const sigma = 2.5;
    const dryden = new DrydenLateralTurbulence(sigma, 200.0, 2026);
    const dt = 0.01;
    const n = 20_000;
    let sum = 0;
    let sum2 = 0;
    for (let i = 0; i < n; i += 1) {
      const w = dryden.step(200.0, dt);
      if (i >= 2000) {
        sum += w;
        sum2 += w * w;
      }
    }
    const count = n - 2000;
    const mean = sum / count;
    const std = Math.sqrt(sum2 / count - mean * mean);
    expect(std).toBeGreaterThan(sigma * 0.75);
    expect(std).toBeLessThan(sigma * 1.25);
  });

  it('symétrie vent +y/-y sur RocketKernel N2 (EMA + Dryden)', () => {
    // Symétrie vent Est (+90°) vs Ouest (-90°) sur RocketKernel avec EMA ordre 5 actif
    const { veh, prop } = loadOracleN2();
    const runWind = (dirDeg: number) => {
      const k = new RocketKernel();
      k.setWindField({ meanSurfaceMS: 10.0, directionDeg: dirDeg, drydenSigmaMS: 0.0 });
      const sc: ScenarioSpec = {
        id: 'sym-wind',
        title: 'Symétrie vent',
        initial: { latDeg: 0.0, lonDeg: 0.0, altM: 0.0, azimuthDeg: 90.0, pitchDeg: 90.0 },
        flags: {
          ...DEFAULT_N1_FLAGS,
          earthRotation: false,
          windAndDryden: true,
          emaActuator5thOrder: true,
        },
        propulsionMode: 'steady_only',
        dtInternalS: 0.01,
        prngSeed: 7,
      };
      const ctrl = new GravityTurnController({
        kp: 1.26,
        kd: 0.67,
        tKickS: 100.0, // vertical pur pour tester la symétrie exacte
      });
      k.reset(veh, sc, ctrl, prop);
      return k.step_frame(5.0);
    };
    const vPos = runWind(90.0);
    const vNeg = runWind(-90.0);
    // Vitesse Est opposée exactement par symétrie (Terre non tournante, équateur)
    expect(vPos.diag[DIAG_INDEX.V_NED_E]! + vNeg.diag[DIAG_INDEX.V_NED_E]!).toBeCloseTo(0.0, 5);
    expect(Math.abs(vPos.diag[DIAG_INDEX.V_NED_E]!)).toBeGreaterThan(0.1);
  });
});

describe('Couplage N2/N3 — Reproduction S4 (pas de tir) et S5 (17 états couplés)', () => {
  it('reproduit S4 (pinces asynchrones +30 ms et twang) contre l’oracle Radau', () => {
    const { veh } = loadOracleN2();
    const s4Csv = parseNumericCsv(
      fs.readFileSync(path.join(REPO_ROOT, 'data/reference/s4_pad_twang.csv'), 'utf-8'),
    );
    const padParams = derivePadParamsFromVehicle(veh, {
      releaseTimesS: [2.0, 2.01, 2.02, 2.03],
    });
    const sim = simulatePadLiftoffTwang(padParams, {
      thrustMaxN: 245_000.0,
      tThrustRampS: 1.6,
      tEndS: 3.2,
      dtOutS: 0.005,
      dtInternalS: 0.0005,
    });

    const zErr = computeSeriesError(sim.t, sim.zUpM, s4Csv.rows.map((r) => r['z_up_m']!));
    const yErr = computeSeriesError(sim.t, sim.yLatM, s4Csv.rows.map((r) => r['y_lat_m']!));
    const thErr = computeSeriesError(sim.t, sim.thetaDeg, s4Csv.rows.map((r) => r['theta_deg']!));

    expect(zErr.maxAbsError).toBeLessThan(1e-2);
    expect(yErr.maxAbsError).toBeLessThan(1e-2);
    expect(thErr.maxAbsError).toBeLessThan(0.05);
  });

  it('reproduit S5 (rafale 15 m/s à Max-Q N2, 17 états couplés, Strang exponentiel sur i_q)', () => {
    const { flexMaxQ, gainsN2 } = loadOracleN2();
    const s5Csv = parseNumericCsv(
      fs.readFileSync(path.join(REPO_ROOT, 'data/reference/s5_maxq_gust_17states.csv'), 'utf-8'),
    );
    const rocket = new CoupledFlexibleRocket(flexMaxQ, {
      aeroEnabled: true,
      dampingEnabled: true,
      sloshEnabled: true,
      distributedAeroFlex: false,
    });
    const sim = simulateClosedLoopGust(rocket, gainsN2, {
      useNotch: true,
      windGustMS: 15.0,
      tEndS: 6.0,
      dtOutS: 0.005,
      dtInternalS: 0.0005,
    });

    const thErr = computeSeriesError(sim.t, sim.thetaDeg, s5Csv.rows.map((r) => r['theta_deg']!));
    const betaErr = computeSeriesError(sim.t, sim.betaDeg, s5Csv.rows.map((r) => r['beta_deg']!));
    const eta1Err = computeSeriesError(sim.t, sim.eta1, s5Csv.rows.map((r) => r['eta_1']!));

    expect(thErr.maxAbsError).toBeLessThan(0.05);
    expect(betaErr.maxAbsError).toBeLessThan(0.05);
    expect(eta1Err.maxAbsError).toBeLessThan(1e-2);
  });
});

describe('Couplage N2/N3 — Preuve 4 (C4), Preuve 5 (convergence), D1 et Pas de tir 9 états', () => {
  it('calcule les marges exactes 17 états (stable avec notch, instable sans) et quantifie D1', () => {
    const { flexMaxQ, gainsN2 } = loadOracleN2();
    const ema = new EmaActuator5thOrder(DEFAULT_EMA_PARAMS);

    const rocketBase = new CoupledFlexibleRocket(flexMaxQ, { distributedAeroFlex: false });
    const mWithNotch = evaluateExactMargins17(rocketBase, ema, gainsN2, true);
    const mNoNotch = evaluateExactMargins17(rocketBase, ema, gainsN2, false);

    expect(mWithNotch.stable).toBe(true);
    expect(mWithNotch.lfgmDb).toBeGreaterThan(6.0);
    expect(mWithNotch.hfgmDb).toBeGreaterThan(6.0);
    expect(mWithNotch.phaseMarginDeg).toBeGreaterThan(30.0);
    expect(mWithNotch.delayMarginMs).toBeGreaterThan(100.0);
    expect(mNoNotch.stable).toBe(false); // sans notch : instable

    // D1 : charges aérodynamiques réparties sur 6 tronçons excitant eta_1 et eta_2
    const rocketD1 = new CoupledFlexibleRocket(flexMaxQ, { distributedAeroFlex: true });
    const mD1 = evaluateExactMargins17(rocketD1, ema, gainsN2, true);
    expect(mD1.stable).toBe(true);
    // Vérifie que D1 modifie réellement l'excitation modale par rapport au modèle concentré
    const simBase = simulateClosedLoopGust(rocketBase, gainsN2, { tEndS: 3.0, windGustMS: 15.0 });
    const simD1 = simulateClosedLoopGust(rocketD1, gainsN2, { tEndS: 3.0, windGustMS: 15.0 });
    const maxEtaBase = Math.max(...simBase.eta1.map(Math.abs));
    const maxEtaD1 = Math.max(...simD1.eta1.map(Math.abs));
    expect(Math.abs(maxEtaD1 - maxEtaBase)).toBeGreaterThan(0.01);
  });

  it('Diagnostic A : linéarisation 9 états du pas de tir via FRF directe (sans singularité lambda = 0)', () => {
    const { veh, prop } = loadOracleN2();
    const padParams = derivePadParamsFromVehicle(veh);
    const ema = new EmaActuator5thOrder(DEFAULT_EMA_PARAMS);

    // Sans notch avec psi_imu défavorable (+0.0020) : instable (confirme Diagnostic A de Gemini)
    const noNotch = evaluatePadLinearStability(padParams, ema, {
      thrustN: prop.steadyState.thrustSlSsN,
      lGimbalM: veh.propulsion.lExitFromCgM,
      psiImuTwang: 0.002,
      kp: 2.8,
      kd: 1.8,
      notch: null,
    });
    expect(noNotch.stable).toBe(false);

    // Avec filtre notch 2.8 Hz sur kp=2.8 : stabilisé mais marge serrée (révèle le compromis gain/twang)
    const withNotchAggressive = evaluatePadLinearStability(padParams, ema, {
      thrustN: prop.steadyState.thrustSlSsN,
      lGimbalM: veh.propulsion.lExitFromCgM,
      psiImuTwang: 0.002,
      kp: 2.8,
      kd: 1.8,
      notch: { f0Hz: 2.8, zetaNum: 0.02, zetaDen: 1.2 },
    });
    expect(withNotchAggressive.stable).toBe(true);
    expect(withNotchAggressive.phaseMarginDeg).toBeGreaterThan(0.0);

    // Avec gain pas de tir modéré + notch 2.8 Hz : marges confortables via FRF directe
    const withNotchBalanced = evaluatePadLinearStability(padParams, ema, {
      thrustN: prop.steadyState.thrustSlSsN,
      lGimbalM: veh.propulsion.lExitFromCgM,
      psiImuTwang: 0.002,
      kp: 1.4,
      kd: 1.0,
      notch: { f0Hz: 2.8, zetaNum: 0.02, zetaDen: 1.2 },
    });
    expect(withNotchBalanced.stable).toBe(true);
    expect(withNotchBalanced.phaseMarginDeg).toBeGreaterThan(20.0);
    expect(withNotchBalanced.delayMarginMs).toBeGreaterThan(40.0);
  });

  it('Preuve 4 (C4) : 100 % d’accord binaire marges fréquentielles <-> simulation temporelle couplée', () => {
    const { flexMaxQ, gainsN2 } = loadOracleN2();
    const rocket = new CoupledFlexibleRocket(flexMaxQ, { distributedAeroFlex: false });
    const report = runConcordanceC4(rocket, gainsN2, DEFAULT_EMA_PARAMS);
    for (const c of report.cases) {
      expect(c.agreed, `${c.label} (early=${c.peakEarlyDeg.toFixed(4)}°, late=${c.peakLateDeg.toFixed(4)}°)`).toBe(
        true,
      );
    }
    expect(report.allAgreed).toBe(true);
  });

  it('Preuve 5 : convergence multi-cadence (Strang exponentiel) d’ordre >= 1.8 en raffinant h', () => {
    const { flexMaxQ, gainsN2 } = loadOracleN2();
    const rocket = new CoupledFlexibleRocket(flexMaxQ, { distributedAeroFlex: true });
    const run = (dtInt: number) =>
      simulateClosedLoopGust(rocket, gainsN2, {
        tEndS: 2.5,
        dtOutS: 0.01,
        dtInternalS: dtInt,
        windGustMS: 15.0,
      }).thetaDeg;

    const ref = run(0.000125);
    const s1 = run(0.001);
    const s05 = run(0.0005);
    let e1 = 0;
    let e05 = 0;
    for (let i = 0; i < ref.length; i += 1) {
      e1 = Math.max(e1, Math.abs(s1[i]! - ref[i]!));
      e05 = Math.max(e05, Math.abs(s05[i]! - ref[i]!));
    }
    const order = Math.log2(e1 / Math.max(e05, 1e-15));
    expect(e05).toBeLessThan(2e-4);
    expect(order).toBeGreaterThan(1.85);
  });

  it('campagne Monte Carlo LHS headless déterministe sur la grille dispersée N2', () => {
    const { flexMaxQ, gainsN2 } = loadOracleN2();
    const mc1 = runMonteCarloFlexMargins(flexMaxQ, gainsN2, { nSamples: 12, seed: 2026 });
    const mc2 = runMonteCarloFlexMargins(flexMaxQ, gainsN2, { nSamples: 12, seed: 2026 });
    expect(mc1).toEqual(mc2); // déterminisme exact
    expect(mc1.complianceRate).toBe(1.0);
    expect(mc1.minLfgmDb).toBeGreaterThan(6.0);
    expect(mc1.minHfgmDb).toBeGreaterThan(6.0);
  });
});
