import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  DIAG_INDEX,
  RAD_TO_DEG,
  parsePropulsionTableSpec,
  parseVehicleSpec,
} from '@projetfusee/specs';
import { RocketKernel, buildFalcon9AscentPropulsionTable } from '@projetfusee/kernel';
import {
  FlightStateflowMachine,
  NeuralAscentController,
  buildSeededAscentMlpSpec,
} from '@projetfusee/gnc';
import {
  ASCENT_CALIBRATION_SCENARIOS,
  DEFAULT_FALCON9_ASCENT_PARAMS,
  DEFAULT_FALCON9_LANDING_CONVEX_PARAMS,
  DEFAULT_GENERIQUE_ASCENT_PARAMS,
  DEFAULT_RETURN_PHYSICS_FLAGS,
  LANDING_CALIBRATION_SCENARIOS,
  PRESET_PHYSICS_N3,
  trainAscentNeuralBatch,
  trainLandingNeuralBatch,
} from '../src/index.js';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const falcon9 = parseVehicleSpec(
  JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'data/vehicles/falcon9.json'), 'utf-8')),
);
const propF9 = buildFalcon9AscentPropulsionTable(falcon9);
const generique = parseVehicleSpec(
  JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'data/vehicles/generique.json'), 'utf-8')),
);
const propGen = parsePropulsionTableSpec(
  JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'data/tables/propulsion_0d_generique.json'), 'utf-8')),
);

describe('Stateflow physique & Régulateur Réseau de Neurones (MLP) — Falcon 9 & Micro-lanceur N2', () => {
  it('Stateflow physique : transitions sans horloge t (Vol Auto & Vol Libre + hystérésis)', () => {
    const sf = new FlightStateflowMachine();
    expect(sf.update({ altM: 0, vVertMS: 0, qDynPa: 0, mach: 0, thrustN: 0, massKg: 549_000, towerHeightM: 65 })).toBe('ON_PAD');
    expect(sf.update({ altM: 12, vVertMS: 18, qDynPa: 200, mach: 0.05, thrustN: 7_600_000, massKg: 545_000, towerHeightM: 65 })).toBe('TOWER_CLEAR');
    expect(sf.update({ altM: 500, vVertMS: 120, qDynPa: 7_000, mach: 0.35, thrustN: 7_600_000, massKg: 500_000, towerHeightM: 65 })).toBe('SUBSONIC_ASCENT');
    expect(sf.update({ altM: 11_000, vVertMS: 320, qDynPa: 28_000, mach: 1.1, thrustN: 5_500_000, massKg: 360_000, towerHeightM: 65 })).toBe('MAX_Q_TRANSONIC');
    // Hystérésis : reste en MAX_Q_TRANSONIC à 13,5 kPa
    expect(sf.update({ altM: 15_000, vVertMS: 450, qDynPa: 13_500, mach: 1.38, thrustN: 7_800_000, massKg: 310_000, towerHeightM: 65 })).toBe('MAX_Q_TRANSONIC');
    // Sortie franche en SUPERSONIC_ASCENT
    expect(sf.update({ altM: 32_000, vVertMS: 950, qDynPa: 4_000, mach: 3.1, thrustN: 8_100_000, massKg: 220_000, towerHeightM: 65 })).toBe('SUPERSONIC_ASCENT');
    // Coupure moteur (MECO ou vol libre) -> EXOATM_COAST
    expect(sf.update({ altM: 95_000, vVertMS: 1200, qDynPa: 5, mach: 8.0, thrustN: 0, massKg: 138_000, towerHeightM: 65 })).toBe('EXOATM_COAST');
    // Descente atmosphérique puis atterrissage puis posé
    expect(sf.update({ altM: 25_000, vVertMS: -800, qDynPa: 18_000, mach: 2.5, thrustN: 0, massKg: 32_000, towerHeightM: 65 })).toBe('ENTRY_DESCENT');
    expect(sf.update({ altM: 1_800, vVertMS: -140, qDynPa: 9_000, mach: 0.45, thrustN: 800_000, massKg: 29_000, towerHeightM: 65 })).toBe('TERMINAL_LANDING');
    expect(sf.update({ altM: 0.1, vVertMS: -0.4, qDynPa: 0, mach: 0, thrustN: 0, massKg: 26_000, towerHeightM: 65 })).toBe('TOUCHDOWN');
  });

  it('Batch MLP Décollage : entraîne sur les mêmes scénarios pour Falcon 9 et Micro-lanceur N2 et compare au PID', () => {
    const defaultIds = ASCENT_CALIBRATION_SCENARIOS.filter((s) => s.defaultSelected).map((s) => s.id);

    const f9Res = trainAscentNeuralBatch(
      falcon9,
      propF9,
      PRESET_PHYSICS_N3,
      DEFAULT_FALCON9_ASCENT_PARAMS,
      defaultIds,
      'veh-falcon9-b5',
      'veh-falcon9-b5',
      { generations: 10, population: 5, seed: 2026, flightGate: false }, // garde de vol testée dans neural_es_ascent.test.ts (trop longue ici)
    );
    expect(f9Res.neuralSummary.passCount).toBe(defaultIds.length);
    expect(f9Res.history[f9Res.history.length - 1]!.score).toBeGreaterThanOrEqual(f9Res.history[0]!.score);
    expect(f9Res.comparison.neural.eqKpMaxQ).toBeGreaterThan(1.0);
    expect(f9Res.paramNode.params?.domain).toBe('ascent');

    // Déterminisme bit-à-bit
    const f9Res2 = trainAscentNeuralBatch(
      falcon9,
      propF9,
      PRESET_PHYSICS_N3,
      DEFAULT_FALCON9_ASCENT_PARAMS,
      defaultIds,
      'veh-falcon9-b5',
      'veh-falcon9-b5',
      { generations: 10, population: 5, seed: 2026, flightGate: false }, // garde de vol testée dans neural_es_ascent.test.ts (trop longue ici)
    );
    expect(f9Res.trainedMlp.weights).toEqual(f9Res2.trainedMlp.weights);

    // Même batch MLP sur le Micro-lanceur générique N2
    const n2Res = trainAscentNeuralBatch(
      generique,
      propGen,
      PRESET_PHYSICS_N3,
      DEFAULT_GENERIQUE_ASCENT_PARAMS,
      defaultIds,
      'veh-generique-n2',
      'veh-generique-n2',
      { generations: 10, population: 5, seed: 2026, flightGate: false }, // garde de vol testée dans neural_es_ascent.test.ts (trop longue ici)
    );
    expect(n2Res.neuralSummary.passCount).toBe(defaultIds.length);
    expect(n2Res.comparison.neural.lfgmDb).toBeGreaterThanOrEqual(6.0);
    expect(n2Res.comparison.neural.hfgmDb).toBeGreaterThanOrEqual(6.0);
  });

  it('Vol 6-DOF N3 en boucle fermée piloté par NeuralAscentController (Falcon 9 + Micro-lanceur N2)', () => {
    for (const { veh, prop, params, tEnd, minAltKm } of [
      { veh: falcon9, prop: propF9, params: DEFAULT_FALCON9_ASCENT_PARAMS, tEnd: 120, minAltKm: 38 },
      { veh: generique, prop: propGen, params: DEFAULT_GENERIQUE_ASCENT_PARAMS, tEnd: 135, minAltKm: 30 },
    ]) {
      const mlpSpec = buildSeededAscentMlpSpec({
        kp: params.kp,
        kd: params.kd,
        ki: params.ki ?? 0.08,
        betaMaxDeg: params.betaMaxDeg,
        notchF0Hz: params.notchF0Hz,
        notchZetaNum: params.notchZetaNum,
        notchZetaDen: params.notchZetaDen,
        throttleMin: params.throttleMin,
        qBucketStartPa: params.qBucketStartPa,
        qLimitPa: params.qLimitPa,
      });
      const ctrl = new NeuralAscentController({
        mlpSpec,
        betaMaxDeg: params.betaMaxDeg,
        towerHeightM: veh.pad.towerHeightM,
        kickDeg: params.kickDeg,
        kickDurationS: params.kickDurationS,
        qBucketStartPa: params.qBucketStartPa,
        qLimitPa: params.qLimitPa,
        throttleMin: params.throttleMin,
        useNotch: true,
        notchF0Hz: params.notchF0Hz,
        notchZetaNum: params.notchZetaNum,
        notchZetaDen: params.notchZetaDen,
        authorityGainScheduling: true,
      });
      const k = new RocketKernel();
      let v = k.reset(
        veh,
        {
          id: 'NN_6DOF_TEST',
          title: 'Ascension 6-DOF MLP',
          initial: { latDeg: 28.6, lonDeg: -80.6, altM: 0, azimuthDeg: 90, pitchDeg: 90 },
          flags: PRESET_PHYSICS_N3,
          propulsionMode: 'steady_only',
          dtInternalS: 0.02,
          prngSeed: 2026,
        },
        ctrl,
        prop,
      );
      let maxAlphaDeg = 0;
      const visitedStates = new Set<string>();
      for (let i = 0; i < Math.round(tEnd / 0.2); i += 1) {
        v = k.step_frame(0.2);
        visitedStates.add(ctrl.getCurrentStateflow());
        if (v.t > 5 && v.diag[DIAG_INDEX.Q_DYN_PA]! > 5_000) {
          maxAlphaDeg = Math.max(maxAlphaDeg, Math.abs(v.diag[DIAG_INDEX.ALPHA_RAD]! * RAD_TO_DEG));
        }
      }
      expect(v.diag[DIAG_INDEX.ALT_M]! / 1000).toBeGreaterThan(minAltKm);
      expect(maxAlphaDeg).toBeLessThan(6.5);
      const visited = [...visitedStates];
      expect(visited, `${veh.name} (alt=${(v.diag[DIAG_INDEX.ALT_M]! / 1000).toFixed(1)}km, M=${v.diag[DIAG_INDEX.MACH]!.toFixed(2)}, q=${(v.diag[DIAG_INDEX.Q_DYN_PA]! / 1000).toFixed(1)}kPa)`).toContain('TOWER_CLEAR');
      expect(visited, `${veh.name}`).toContain('MAX_Q_TRANSONIC');
      expect(visited, `${veh.name} (alt=${(v.diag[DIAG_INDEX.ALT_M]! / 1000).toFixed(1)}km, M=${v.diag[DIAG_INDEX.MACH]!.toFixed(2)}, q=${(v.diag[DIAG_INDEX.Q_DYN_PA]! / 1000).toFixed(1)}kPa)`).toContain('SUPERSONIC_ASCENT');
      expect(ctrl.getTelemetry().hiddenActivations.length).toBe(8);
    }
  });

  it('Batch MLP Retour sur Terre (Barge ASDS Falcon 9) entraîné sur les mêmes scénarios', () => {
    const landIds = LANDING_CALIBRATION_SCENARIOS.filter((s) => s.defaultSelected).map((s) => s.id);
    const res = trainLandingNeuralBatch(
      falcon9.firstStageReturn!,
      DEFAULT_RETURN_PHYSICS_FLAGS,
      DEFAULT_FALCON9_LANDING_CONVEX_PARAMS,
      landIds,
      'veh-falcon9-b5',
      { generations: 6, population: 4, seed: 2026 },
    );
    const passCount = res.neuralResults.filter((r) => r.status === 'pass').length;
    expect(res.history[res.history.length - 1]!.score).toBeGreaterThanOrEqual(res.history[0]!.score);
    expect(passCount).toBeGreaterThanOrEqual(Math.max(1, landIds.length - 1));
  });
});
