import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_N1_FLAGS,
  DIAG_INDEX,
  STATE_INDEX,
  parseVehicleSpec,
  type ScenarioSpec,
} from '@projetfusee/specs';
import { RocketKernel, buildFalcon9AscentPropulsionTable } from '@projetfusee/kernel';
import {
  GravityTurnController,
  ManualActuatorController,
  allocateActuatorGroups,
} from '@projetfusee/gnc';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const vehF9 = parseVehicleSpec(JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'data/vehicles/falcon9.json'), 'utf8')));
const propF9 = buildFalcon9AscentPropulsionTable(vehF9);

describe('Vol Libre — Mixeur par groupes d’actionneurs (TVC, RCS N₂, Grid Fins) et SAS', () => {
  it('aligne exactement les signes TVC, RCS N₂ et Grid Fins sur les 3 axes (tangage, lacet, roulis)', () => {
    const groupsAll = { tvc: true, rcs: true, gridFins: true, legsDeployed: false, engineCluster: 9 as const };
    const { cmd, telemetry } = allocateActuatorGroups(
      { pitch: 1, yaw: 1, roll: 1, throttle: 1 },
      groupsAll,
      { qDynPa: 15_000, mach: 0.4, thrustFullN: 7_605_000 },
      vehF9,
      { mode: 'manual', maxEngines: 9, betaMaxDeg: 5, minThrottle: 0.57 },
    );

    // TVC betaPitch > 0 => My < 0 ; externes (RCS + Grid Fins) doivent aussi produire My < 0 et Mz < 0 !
    expect(cmd.betaPitchRad).toBeGreaterThan(0);
    expect(cmd.betaYawRad).toBeGreaterThan(0);
    expect(cmd.mExtPitchNm!).toBeLessThan(0);
    expect(cmd.mExtYawNm!).toBeLessThan(0);
    // Roulis positif => Mx > 0 (différentiel moteurs + RCS + Grid Fins)
    expect(cmd.mExtRollNm!).toBeGreaterThan(0);
    expect(telemetry.tvcRollNm).toBeGreaterThan(0);
    expect(telemetry.gridFinAuthorityPct).toBeGreaterThan(70);
  });

  it('prouve l’effet physique des Grid Fins : nul dans le vide, actif en atmosphère et creux transsonique à Mach 1', () => {
    const gfOnly = { tvc: false, rcs: false, gridFins: true, legsDeployed: false, engineCluster: 0 as const };
    const vac = allocateActuatorGroups(
      { pitch: 1, yaw: 0, roll: 0, throttle: 0 },
      gfOnly,
      { qDynPa: 0, mach: 0, thrustFullN: 7_605_000 },
      vehF9,
      { mode: 'manual', maxEngines: 9, betaMaxDeg: 5, minThrottle: 0.57 },
    );
    const sub = allocateActuatorGroups(
      { pitch: 1, yaw: 0, roll: 0, throttle: 0 },
      gfOnly,
      { qDynPa: 12_000, mach: 0.3, thrustFullN: 7_605_000 },
      vehF9,
      { mode: 'manual', maxEngines: 9, betaMaxDeg: 5, minThrottle: 0.57 },
    );
    const trans = allocateActuatorGroups(
      { pitch: 1, yaw: 0, roll: 0, throttle: 0 },
      gfOnly,
      { qDynPa: 12_000, mach: 1.0, thrustFullN: 7_605_000 },
      vehF9,
      { mode: 'manual', maxEngines: 9, betaMaxDeg: 5, minThrottle: 0.57 },
    );

    expect(vac.cmd.mExtPitchNm).toBe(0);
    expect(vac.telemetry.gridFinAuthorityPct).toBe(0);
    expect(Math.abs(sub.cmd.mExtPitchNm!)).toBeGreaterThan(100_000);
    expect(Math.abs(trans.cmd.mExtPitchNm!) / Math.abs(sub.cmd.mExtPitchNm!)).toBeCloseTo(0.55, 2);
  });

  it('fait tourner le booster dans le vide via RCS N₂ seul (moteurs coupés) et respecte les signes TVC en 6-DOF', () => {
    const kRcs = new RocketKernel();
    const ctrlRcs = new ManualActuatorController({ vehicle: vehF9 });
    ctrlRcs.setMode('manual');
    ctrlRcs.setGroups({ tvc: false, rcs: true, gridFins: false, engineCluster: 0 });
    ctrlRcs.setStick({ pitch: 1, yaw: 1, roll: 1, throttle: 0 });

    const scVac: ScenarioSpec = {
      id: 'rcs-vac-proof',
      title: 'RCS vide',
      initial: { latDeg: 28.5, lonDeg: -80.6, altM: 120_000, azimuthDeg: 90, pitchDeg: 90 },
      flags: { ...DEFAULT_N1_FLAGS, atmosphere: false, jetDamping: false },
      propulsionMode: 'steady_only',
      dtInternalS: 0.02,
      prngSeed: 1,
    };
    kRcs.reset(vehF9, scVac, ctrlRcs, propF9);
    const vRcs = kRcs.step_frame(2.0);
    expect(vRcs.state[STATE_INDEX.OMEGA_X]!).toBeGreaterThan(0);
    expect(vRcs.state[STATE_INDEX.OMEGA_Y]!).toBeLessThan(0);
    expect(vRcs.state[STATE_INDEX.OMEGA_Z]!).toBeLessThan(0);

    // Vérification du même signe avec TVC seul (moteurs allumés, RCS coupé)
    const kTvc = new RocketKernel();
    const ctrlTvc = new ManualActuatorController({ vehicle: vehF9 });
    ctrlTvc.setMode('manual');
    ctrlTvc.setGroups({ tvc: true, rcs: false, gridFins: false, engineCluster: 9 });
    ctrlTvc.setStick({ pitch: 1, yaw: 1, roll: 1, throttle: 1 });
    kTvc.reset(vehF9, scVac, ctrlTvc, propF9);
    const vTvc = kTvc.step_frame(0.5);
    expect(vTvc.state[STATE_INDEX.OMEGA_X]!).toBeGreaterThan(0);
    expect(vTvc.state[STATE_INDEX.OMEGA_Y]!).toBeLessThan(0);
    expect(vTvc.state[STATE_INDEX.OMEGA_Z]!).toBeLessThan(0);
  });

  it('amortit une rotation 3 axes initiale en mode SAS AMORTI et permet la reprise en main AUTO → SAS en plein vol', () => {
    const k = new RocketKernel();
    const autoCtrl = new GravityTurnController({ kp: 4.5, kd: 3.2, betaMaxDeg: 5 });
    const ctrl = new ManualActuatorController({ vehicle: vehF9, autoDelegate: autoCtrl });
    ctrl.setMode('sas');
    ctrl.setGroups({ tvc: true, rcs: true, gridFins: false, engineCluster: 9 });
    ctrl.setStick({ pitch: 0, yaw: 0, roll: 0, throttle: 0.8 });

    const sc: ScenarioSpec = {
      id: 'sas-damp-proof',
      title: 'SAS damping',
      initial: { latDeg: 28.5, lonDeg: -80.6, altM: 1000, azimuthDeg: 90, pitchDeg: 90, omegaB0: [0.35, -0.3, 0.25] },
      flags: { ...DEFAULT_N1_FLAGS, atmosphere: false, jetDamping: false },
      propulsionMode: 'steady_only',
      dtInternalS: 0.01,
      prngSeed: 1,
    };
    k.reset(vehF9, sc, ctrl, propF9);
    const w0Norm = Math.hypot(0.35, -0.3, 0.25);
    const vAfter = k.step_frame(7.0);
    const w1Norm = Math.hypot(
      vAfter.state[STATE_INDEX.OMEGA_X]!,
      vAfter.state[STATE_INDEX.OMEGA_Y]!,
      vAfter.state[STATE_INDEX.OMEGA_Z]!,
    );
    expect(w1Norm).toBeLessThan(w0Norm * 0.15);

    // Reprise en main à chaud AUTO -> SAS avec dérive latérale 3D (CROSSRANGE_M et LOCAL_EAST_M exposés)
    ctrl.setMode('auto');
    k.reset(
      vehF9,
      { ...sc, initial: { latDeg: 28.5, lonDeg: -80.6, altM: 0, azimuthDeg: 90, pitchDeg: 90 }, flags: { ...DEFAULT_N1_FLAGS, windAndDryden: true } },
      ctrl,
      propF9,
    );
    k.setWindField({ meanSurfaceMS: 10, directionDeg: 0, drydenSigmaMS: 0, seed: 1 });
    k.step_frame(8.0);
    ctrl.setMode('sas');
    ctrl.setStick({ pitch: 0.4, yaw: 0.3, roll: 0, throttle: 0.9 });
    const vMid = k.step_frame(6.0);
    expect(Number.isFinite(vMid.diag[DIAG_INDEX.CROSSRANGE_M]!)).toBe(true);
    expect(Number.isFinite(vMid.diag[DIAG_INDEX.LOCAL_EAST_M]!)).toBe(true);
    expect(Math.abs(vMid.diag[DIAG_INDEX.CROSSRANGE_M]!)).toBeGreaterThan(1.0);
    expect(vMid.cBNed?.length).toBe(9);
  });

  it('respecte la discipline headless (zéro physique dans sim_views.ts et free_flight_panel.ts)', () => {
    for (const rel of ['apps/shared/sim_views.ts', 'apps/shared/free_flight_panel.ts']) {
      const src = fs.readFileSync(path.join(REPO_ROOT, rel), 'utf8');
      expect(src).not.toContain('us76Atmosphere');
      expect(src).not.toContain('jorgensenNormalAndMoment');
      expect(src).not.toContain('gravityJ2Eci');
    }
  });
});
