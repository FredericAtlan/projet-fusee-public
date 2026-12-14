/**
 * Caractérisation (fiche 52) du réseau d'atterrissage contre la loi convexe, sur 40 cas de dispersion TENUS À L'ÉCART (x₀ ±250 m, vent ±12 m/s,
 * masse ±8 %, poussée ±3 %, générateur congruentiel fixe). Mesures du 2026-12-12 figées ; ce n'est pas une validation de l'atterrisseur.
 *  - réseau amorcé (poids de départ) : 9/40 posés (convexe : 37/40), vitesse de contact médiane 2,45 m/s contre 0,98 ;
 *  - après ES 6×4 (réglage du test existant) : 40/40 posés mais vitesse médiane 2,33 m/s (limite de contact 3 m/s) ;
 *  - ES 30×8 (non rejoué ici, 11 s) : 33/40 posés sur les mêmes cas tenus à l'écart alors que les 4 scénarios d'entraînement sont tous posés = surapprentissage.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { parseVehicleSpec } from '@projetfusee/specs';
import { simulateLandingBurn } from '@projetfusee/kernel';
import { createLandingGuidanceFromParams } from '@projetfusee/gnc';
import { DEFAULT_FALCON9_LANDING_CONVEX_PARAMS, DEFAULT_RETURN_PHYSICS_FLAGS, LANDING_CALIBRATION_SCENARIOS, trainLandingNeuralBatch } from '../src/index.js';
import { LANDING_ES_DEFAULTS } from '../src/neural_trainer.js';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const f9 = parseVehicleSpec(JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'data/vehicles/falcon9.json'), 'utf-8')));

function lcg(seed: number) {
  let x = seed;
  return () => (x = (x * 1664525 + 1013904223) % 4294967296) / 4294967296;
}
const rnd = lcg(12345);
const held = Array.from({ length: 40 }, () => ({ x0M: -250 + 500 * rnd(), windHorizontalMS: -12 + 24 * rnd(), massErrorFrac: -0.08 + 0.16 * rnd(), thrustErrorFrac: -0.03 + 0.06 * rnd() }));

function stat(params: Parameters<typeof createLandingGuidanceFromParams>[0]): { pose: number; vMed: number } {
  const law = createLandingGuidanceFromParams(params);
  const vs: number[] = [];
  for (const h of held) {
    const r = simulateLandingBurn(f9.firstStageReturn!, law, { ...h, enableMassEstimator: DEFAULT_RETURN_PHYSICS_FLAGS.enableMassEstimator });
    if (r.outcome === 'pose') vs.push(Math.abs(r.vContactMS));
  }
  vs.sort((a, b) => a - b);
  return { pose: vs.length, vMed: vs[Math.floor(vs.length / 2)] ?? NaN };
}

describe('Réseau d\'atterrissage contre la loi convexe (caractérisation, 40 cas tenus à l\'écart)', () => {
  it('convexe, réseau amorcé et réseau après ES 6×4 : taux de pose et vitesse de contact figés', () => {
    const cvx = stat(DEFAULT_FALCON9_LANDING_CONVEX_PARAMS);
    expect(cvx.pose).toBeGreaterThanOrEqual(35);
    expect(cvx.vMed).toBeLessThan(1.2);

    const seeded = stat({ ...DEFAULT_FALCON9_LANDING_CONVEX_PARAMS, guidanceLaw: 'neural-mlp' });
    expect(seeded.pose).toBeLessThan(15); // le réseau amorcé ne reproduit pas la loi qu'il est censé encoder
    expect(seeded.vMed).toBeGreaterThan(2.0);

    const ids = LANDING_CALIBRATION_SCENARIOS.filter((s) => s.defaultSelected).map((s) => s.id);
    // sans garde de validation (fiche 58) : retrouve la graine 2026 « chanceuse » de la fiche 52
    const res = trainLandingNeuralBatch(f9.firstStageReturn!, DEFAULT_RETURN_PHYSICS_FLAGS, DEFAULT_FALCON9_LANDING_CONVEX_PARAMS, ids, 'veh', { generations: 6, population: 4, seed: 2026, validationGuard: false });
    const es = stat({ ...DEFAULT_FALCON9_LANDING_CONVEX_PARAMS, guidanceLaw: 'neural-mlp', neuralMlp: res.trainedMlp });
    expect(es.pose).toBeGreaterThanOrEqual(38);
    expect(es.vMed).toBeGreaterThan(2.0); // pose, mais à plus de 2× la vitesse de la loi convexe (limite de contact 3 m/s)
  });

  it('garde de validation (fiche 58) : 6×4 graine 3, la garde ne dégrade pas et le score de validation monte ; 30×8 mesuré hors test : 35–39/40 avec contre 33–36/40 sans', () => {
    const ids = LANDING_CALIBRATION_SCENARIOS.filter((s) => s.defaultSelected).map((s) => s.id);
    const run = (validationGuard: boolean) => trainLandingNeuralBatch(f9.firstStageReturn!, DEFAULT_RETURN_PHYSICS_FLAGS, DEFAULT_FALCON9_LANDING_CONVEX_PARAMS, ids, 'veh', { generations: 6, population: 4, seed: 3, validationGuard });
    const sans = run(false);
    const avec = run(true);
    expect(avec.validationGuard).toBeDefined();
    expect(avec.validationGuard!.trainedScore).toBeGreaterThan(avec.validationGuard!.seedScore + 0.5); // 0,31 → 1,44 : la graine échoue presque tous les cas de validation
    expect(avec.validationGuard!.rejected).toBeGreaterThanOrEqual(1);
    const a = stat({ ...DEFAULT_FALCON9_LANDING_CONVEX_PARAMS, guidanceLaw: 'neural-mlp', neuralMlp: avec.trainedMlp });
    const b = stat({ ...DEFAULT_FALCON9_LANDING_CONVEX_PARAMS, guidanceLaw: 'neural-mlp', neuralMlp: sans.trainedMlp });
    expect(a.pose).toBeGreaterThanOrEqual(b.pose); // 33 contre 28
  }, 300000);
});

describe('Réglage par défaut de l\'ES d\'atterrissage (fiche 58)', () => {
  it('30 générations × 8 (mesure de la fiche 58 : 36,3/40 hors entraînement contre 31,8 à 6×4) ; l\'entraînement sans options en dépend', () => {
    expect(LANDING_ES_DEFAULTS).toEqual({ generations: 30, population: 8 });
  });
});
