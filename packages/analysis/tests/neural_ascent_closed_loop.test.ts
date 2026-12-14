/**
 * Boucle fermée 6-DOF de l'ascension (fiche 54) : PID (GravityTurnController), réseau amorcé et réseau entraîné par ES, Falcon 9 du dépôt, physiques N3 (flexion 3D, EMA,
 * ballottement, vent + Dryden + jet-stream), 5 cas (nominal + 4 dispersions de masse, poussée, vent, jet-stream, pitchover, générateur congruentiel fixe), 150 s.
 * Défaut mis en évidence le 2026-12-13 : l'ES de la fiche 53 (poids du coupe-bande gelés, mais copies du numérateur libres dans les neurones 8 à 11) donnait un réseau qui
 * divergeait en vol souple (α jusqu'à 150°, 7 cas dispersés sur 8) alors que toutes les marges linéaires étaient bonnes. Correctif : ces copies sont gelées.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { DIAG_INDEX, parseVehicleSpec } from '@projetfusee/specs';
import { RocketKernel, buildFalcon9AscentPropulsionTable } from '@projetfusee/kernel';
import { GravityTurnController, NeuralAscentController, buildSeededAscentMlpSpec } from '@projetfusee/gnc';
import type { NeuralMlpSpec } from '@projetfusee/specs';
import { ASCENT_CALIBRATION_SCENARIOS, DEFAULT_FALCON9_ASCENT_PARAMS as P, PRESET_PHYSICS_N3, trainAscentNeuralBatch } from '../src/index.js';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const f9 = parseVehicleSpec(JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'data/vehicles/falcon9.json'), 'utf-8')));
const prop = buildFalcon9AscentPropulsionTable(f9);
const FLAGS = { ...PRESET_PHYSICS_N3, windAndDryden: true };

function lcg(seed: number) {
  let x = seed;
  return () => (x = (x * 1664525 + 1013904223) % 4294967296) / 4294967296;
}
interface Case { mass: number; thr: number; wind: number; dir: number; jet: number; kick: number; seed: number }

function controller(kind: 'pid' | 'nn', spec: NeuralMlpSpec | null, kickD: number): GravityTurnController | NeuralAscentController {
  if (kind === 'pid') {
    return new GravityTurnController({
      kp: P.kp, kd: P.kd, ki: P.ki ?? 0, gainScheduleEnabled: P.gainScheduleEnabled, gainSchedule: P.gainSchedule, stateflowEnabled: true, integralLimitRad: 0.08,
      useNotch: P.useNotch, notchF0Hz: P.notchF0Hz, notchZetaNum: P.notchZetaNum, notchZetaDen: P.notchZetaDen, towerHeightM: f9.pad.towerHeightM, authorityGainScheduling: true,
      betaMaxDeg: P.betaMaxDeg, tKickS: P.tKickS, kickDeg: P.kickDeg + kickD, kickDurationS: P.kickDurationS, azimuthDeg: 90, qBucketStartPa: P.qBucketStartPa,
      qLimitPa: P.qLimitPa, throttleMin: P.throttleMin, tBucketEndS: P.tBucketEndS,
    } as never);
  }
  return new NeuralAscentController({
    mlpSpec: spec!, betaMaxDeg: P.betaMaxDeg, towerHeightM: f9.pad.towerHeightM, kickDeg: P.kickDeg + kickD, kickDurationS: P.kickDurationS, azimuthDeg: 90,
    throttleMin: P.throttleMin, notchF0Hz: P.notchF0Hz, qBucketStartPa: P.qBucketStartPa, qLimitPa: P.qLimitPa, useNotch: true, notchZetaNum: P.notchZetaNum,
    notchZetaDen: P.notchZetaDen, authorityGainScheduling: true,
  } as never);
}

function fly(kind: 'pid' | 'nn', spec: NeuralMlpSpec | null, c: Case) {
  const veh = { ...f9, mass: { m0Kg: f9.mass.m0Kg * c.mass, mDryKg: f9.mass.mDryKg } };
  const pr = { ...prop, steadyState: { ...prop.steadyState, thrustSlSsN: prop.steadyState.thrustSlSsN * c.thr, thrustVacSsN: prop.steadyState.thrustVacSsN * c.thr } };
  const k = new RocketKernel();
  k.setWindField({ meanSurfaceMS: c.wind, directionDeg: c.dir, drydenSigmaMS: 1.8, seed: c.seed, jetStreamPeakMS: c.jet, jetStreamAltM: 11800, jetStreamWidthM: 3200, jetStreamDirDeg: c.dir, jetStreamVeerDegPerKm: 4.5 });
  let v = k.reset(veh, { id: 'F', title: 'F', initial: { latDeg: 28.57, lonDeg: -80.65, altM: 0, azimuthDeg: 90, pitchDeg: 90 }, flags: FLAGS, propulsionMode: 'steady_only', dtInternalS: 0.02, prngSeed: 7 } as never, controller(kind, spec, c.kick), pr as never);
  let alpha = 0;
  let beta = 0;
  for (let i = 0; i < 750; i += 1) {
    v = k.step_frame(0.2);
    const d = v.diag;
    if (v.t > 5 && d[DIAG_INDEX.Q_DYN_PA]! > 5000) alpha = Math.max(alpha, Math.abs(d[DIAG_INDEX.ALPHA_RAD]!) * 57.2958);
    beta = Math.max(beta, Math.abs(d[DIAG_INDEX.BETA_PITCH_RAD]!) * 57.2958);
  }
  return { alpha, beta, altKm: v.diag[DIAG_INDEX.ALT_M]! / 1000, apoKm: v.diag[DIAG_INDEX.APOGEE_KM]! };
}

describe('Ascension en boucle fermée 6-DOF : PID, réseau amorcé, réseau entraîné (Falcon 9, physiques N3, 5 cas)', () => {
  it('le réseau entraîné vole comme le PID : incidence < 12°, braquage < 3°, altitude > 60 km ; le réseau amorcé sature dans certains cas', () => {
    const ids = ASCENT_CALIBRATION_SCENARIOS.filter((s) => s.defaultSelected).map((s) => s.id);
    const seeded = buildSeededAscentMlpSpec({ kp: P.kp, kd: P.kd, ki: P.ki ?? 0.08, betaMaxDeg: P.betaMaxDeg, notchF0Hz: P.notchF0Hz, notchZetaNum: P.notchZetaNum, notchZetaDen: P.notchZetaDen, throttleMin: P.throttleMin, qBucketStartPa: P.qBucketStartPa, qLimitPa: P.qLimitPa });
    const es = trainAscentNeuralBatch(f9, prop, PRESET_PHYSICS_N3, P, ids, 'v', 'veh-falcon9-b5', { generations: 10, population: 5, seed: 2026 }).trainedMlp;
    const rnd = lcg(99);
    const cases: Case[] = [{ mass: 1, thr: 1, wind: 0, dir: 90, jet: 0, kick: 0, seed: 1 }, ...Array.from({ length: 4 }, (_, i) => ({ mass: 0.988 + 0.024 * rnd(), thr: 0.98 + 0.04 * rnd(), wind: 4 + 6 * rnd(), dir: 55 + 70 * rnd(), jet: 12 + 30 * rnd(), kick: -0.45 + 0.9 * rnd(), seed: 10 + i }))];
    const out: Record<string, ReturnType<typeof fly>[]> = {};
    for (const [name, kind, spec] of [['pid', 'pid', null], ['seeded', 'nn', seeded], ['es', 'nn', es]] as const) {
      out[name] = cases.map((c) => fly(kind, spec, c));
      console.log('M', name, out[name]!.map((r) => `α${r.alpha.toFixed(1)}/β${r.beta.toFixed(1)}/h${r.altKm.toFixed(0)}/apo${r.apoKm.toFixed(0)}`).join(' '));
    }
    for (const r of out.pid!) { expect(r.alpha).toBeLessThan(12); expect(r.beta).toBeLessThan(3); expect(r.altKm).toBeGreaterThan(60); }
    // Réseau entraîné AVEC la garde de vol de l'ES (fiche 57) : vole comme le PID sur des cas que la garde n'a pas vus (altitude ≥ 90 % du PID cas par cas). Sans la garde il volait à 36–78 km contre 67–96 km (fiche 56).
    out.es!.forEach((r, i) => { expect(r.alpha).toBeLessThan(12); expect(r.beta).toBeLessThan(3); expect(r.altKm).toBeGreaterThanOrEqual(0.9 * out.pid![i]!.altKm); });
    // Avec la réaction de tuyère du Falcon 9 (4 230 kg, fiche 55) le réseau amorcé NE sature PLUS le braquage (6,3° dans 3 cas sur 5 avec la tuyère par défaut de 180 kg ou sans réaction) : la saturation observée en fiche 54 dépendait de la physique de tuyère.
    for (const r of out.seeded!) expect(r.beta).toBeLessThan(3);
  }, 900000);
});
