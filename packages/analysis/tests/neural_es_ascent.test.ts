/**
 * Optimisation ES du réseau d'ascension (fiche 53). Défaut trouvé le 2026-12-12 : le gain DC du réseau amorcé vaut (somme du numérateur du coupe-bande ≈ 0,0035) /
 * (1 − p1 − p2 ≈ 0,0035) ; une perturbation de 7·10⁻⁴ d'un seul poids du coupe-bande ou de la récurrence IIR casse les gardes. Avec tous les poids libres, l'ES n'a
 * JAMAIS accepté un candidat (0 poids modifié sur 416, quelles que soient la graine et la population). Correctif : ces poids sont gelés dans l'ES.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { parseVehicleSpec } from '@projetfusee/specs';
import { buildFalcon9AscentPropulsionTable } from '@projetfusee/kernel';
import { ASCENT_MLP_E_SCALE, ASCENT_MLP_OMEGA_SCALE, FLIGHT_STATEFLOW_META, NeuralMlpModel } from '@projetfusee/gnc';
import { makeFlightGate } from '../src/neural_flight_gate.js';
import { ASCENT_CALIBRATION_SCENARIOS, DEFAULT_FALCON9_ASCENT_PARAMS, PRESET_PHYSICS_N3, trainAscentNeuralBatch } from '../src/index.js';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const f9 = parseVehicleSpec(JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'data/vehicles/falcon9.json'), 'utf-8')));
const prop = buildFalcon9AscentPropulsionTable(f9);
const ids = ASCENT_CALIBRATION_SCENARIOS.filter((s) => s.defaultSelected).map((s) => s.id);
const train = (generations: number, flightGate = false) =>
  trainAscentNeuralBatch(f9, prop, PRESET_PHYSICS_N3, DEFAULT_FALCON9_ASCENT_PARAMS, ids, 'veh-falcon9-b5', 'veh-falcon9-b5', { generations, population: 5, seed: 2026, flightGate });

describe('ES du réseau d\'ascension : sensibilité du gain DC et poids gelés', () => {
  it('un seul poids du coupe-bande perturbé de 7e-4 change le gain DC de plus de 50 % (cause du défaut)', () => {
    const base = train(0).trainedMlp;
    const trim = new Float64Array([0, 0, 0, 0, 0, 0, 0, 0, 0, 1.0, 0.25, 0.0, FLIGHT_STATEFLOW_META.MAX_Q_TRANSONIC.neuralCode]);
    const kp = (w: number[]) => new NeuralMlpModel({ ...base, weights: w }).linearizePitchLoop(trim, ASCENT_MLP_E_SCALE, ASCENT_MLP_OMEGA_SCALE, 1e-4, 2.15).kpEq;
    const k0 = kp(base.weights);
    const w = [...base.weights];
    w[2 * 13 + 0] += 7e-4; // W1[neurone 2, entrée e(k)] : zéro dans la graine, couplage e → canal ω
    expect(Math.abs(kp(w) / k0 - 1)).toBeGreaterThan(0.5);
  });

  it('l\'ES gèle les poids du coupe-bande et de l\'IIR, modifie les autres, et améliore le score d\'au moins 0,02 (fiche 54 : le gain « de 0,3 » de la fiche 53 venait de mutations destructrices en vol souple)', () => {
    const g0 = train(0);
    const res = train(10);
    const frozen: number[] = [];
    for (let i = 0; i < 8 * 13; i += 1) frozen.push(i);
    for (let j = 0; j < 8; j += 1) frozen.push(13 * 16 + j);
    for (const j of [0, 1, 2, 3, 6]) for (let i = 0; i < 16; i += 1) frozen.push(13 * 16 + 16 + j * 16 + i);
    frozen.push(416 - 22 + 6);
    for (let j = 8; j < 12; j += 1) for (const c of [0, 1, 3, 4, 5, 6]) frozen.push(j * 13 + c); // copies du numérateur du coupe-bande (fiche 54)
    for (const i of frozen) expect(res.trainedMlp.weights[i]).toBeCloseTo(g0.trainedMlp.weights[i]!, 5);
    const changed = res.trainedMlp.weights.filter((w, i) => Math.abs(w - g0.trainedMlp.weights[i]!) > 1e-6).length;
    expect(changed).toBeGreaterThan(100);
    const h = res.history;
    expect(h[h.length - 1]!.score - h[0]!.score).toBeGreaterThan(0.02);
    expect(res.neuralSummary.passCount).toBe(ids.length);
  }, 300000);

  it('garde de vol (fiche 57) : l\'ES sans garde donne un réseau qui ne vole pas comme le PID ; avec la garde le réseau retenu passe', () => {
    const noGate = trainAscentNeuralBatch(f9, prop, PRESET_PHYSICS_N3, DEFAULT_FALCON9_ASCENT_PARAMS, ids, 'veh-falcon9-b5', 'veh-falcon9-b5', { generations: 10, population: 5, seed: 2026, flightGate: false });
    const gate = makeFlightGate(f9, prop, PRESET_PHYSICS_N3, DEFAULT_FALCON9_ASCENT_PARAMS);
    const v = gate.evaluate(noGate.trainedMlp);
    expect(v.pass, v.reason).toBe(false); // altitude plus de 10 % sous le PID
    const withGate = train(10, true);
    expect(withGate.flightGate).toBeDefined();
    expect(withGate.flightGate!.trained.pass).toBe(true);
    expect(withGate.flightGate!.rejected).toBeGreaterThanOrEqual(1);
    expect(withGate.flightGate!.trained.metrics.altKm).toBeGreaterThanOrEqual(gate.limits.altKm);
  }, 300000);
});
