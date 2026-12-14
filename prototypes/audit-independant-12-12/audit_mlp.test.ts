import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { it } from 'vitest';
import { parseVehicleSpec } from '@projetfusee/specs';
import { simulateLandingBurn, type LandingBurnScenario } from '@projetfusee/kernel';
import { ConvexFreeTfGuidance, NeuralLandingGuidance, VerticalHoverslamGuidance, buildSeededLandingMlpSpec, createLandingGuidanceFromParams } from '@projetfusee/gnc';
import { DEFAULT_FALCON9_LANDING_CONVEX_PARAMS, DEFAULT_FALCON9_LANDING_SPRING_PARAMS, DEFAULT_RETURN_PHYSICS_FLAGS, LANDING_CALIBRATION_SCENARIOS, trainLandingNeuralBatch } from '../src/index.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
function mulberry(a: number) { return () => { a |= 0; a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }

it('AUDIT MLP atterrissage : jeu retenu', () => {
  const spec = parseVehicleSpec(JSON.parse(fs.readFileSync(path.join(ROOT, 'data/vehicles/falcon9.json'), 'utf-8'))).firstStageReturn!;
  const P = DEFAULT_FALCON9_LANDING_CONVEX_PARAMS;
  const ids = LANDING_CALIBRATION_SCENARIOS.filter((s) => s.defaultSelected && !s.landingCfg!.fullReturn).map((s) => s.id);
  console.log('scénarios d\'entraînement (atterrissage seul) :', ids.join(', '));
  const tr = trainLandingNeuralBatch(spec, DEFAULT_RETURN_PHYSICS_FLAGS, P, ids, 'audit', { generations: 10, population: 5, seed: 2026 });
  const seeded = buildSeededLandingMlpSpec({ corridorFrac: P.corridorFrac, maxTiltDeg: P.maxTiltDeg, gateAltM: Math.max(P.gateAltM, 130), seed: 2026 });
  const dist = Math.sqrt(seeded.weights.reduce((a, w, i) => a + (w - tr.trainedMlp.weights[i]!) ** 2, 0));
  const norm = Math.sqrt(seeded.weights.reduce((a, w) => a + w * w, 0));
  console.log(`poids : ${seeded.weights.length} ; distance initial→entraîné ${dist.toFixed(3)} (norme initiale ${norm.toFixed(1)}, soit ${(100 * dist / norm).toFixed(2)} %) ; historique ${tr.history[0]!.score} → ${tr.history[tr.history.length - 1]!.score}`);
  const mkNeural = (w: number[]) => new NeuralLandingGuidance({ ...P, guidanceLaw: 'neural-mlp', neuralMlp: { ...seeded, weights: w } });
  const laws: Record<string, () => any> = {
    'vertical 1D': () => new VerticalHoverslamGuidance(P.corridorFrac),
    'ressort (réglages appli)': () => createLandingGuidanceFromParams(DEFAULT_FALCON9_LANDING_SPRING_PARAMS),
    'MLP initial (non entraîné)': () => mkNeural(seeded.weights),
    'MLP entraîné (ES)': () => mkNeural(tr.trainedMlp.weights),
    'loi « convexe »': () => new ConvexFreeTfGuidance({ corridorFrac: P.corridorFrac, maxTiltDeg: P.maxTiltDeg, gateAltM: P.gateAltM, replanPeriodS: P.replanPeriodS, lateralLeadS: P.lateralLeadS }),
  };
  const draw = (seed: number, N: number, k: number) => { const rnd = mulberry(seed); const o: LandingBurnScenario[] = []; for (let i = 0; i < N; i++) { const u = () => (2 * rnd() - 1) * k; o.push({ x0M: 150 * u(), vx0MS: 5 * u(), windHorizontalMS: 15 * u(), massErrorFrac: 0.10 * u(), thrustErrorFrac: 0.05 * u(), dragErrorFrac: 0.15 * u() }); } return o; };
  const sets: [string, LandingBurnScenario[]][] = [
    ['4 scénarios d\'entraînement', ids.map((id) => { const c = LANDING_CALIBRATION_SCENARIOS.find((s) => s.id === id)!.landingCfg!; return { x0M: c.x0M, windHorizontalMS: c.windHorizontalMS, massErrorFrac: c.massErrorFrac, thrustErrorFrac: c.thrustErrorFrac }; })],
    ['300 tirages neufs (enveloppe)', draw(20261212, 300, 1)],
    ['300 tirages neufs (x1,5)', draw(20261213, 300, 1.5)],
    ['300 autres tirages (x1) graine différente', draw(777, 300, 1)],
  ];
  for (const [label, sc] of sets) {
    console.log(`\n--- ${label}`);
    for (const [name, make] of Object.entries(laws)) {
      const law = make(); const out: Record<string, number> = {}; let prop = 0, nP = 0, mx = 0;
      for (const s of sc) { law.reset?.(); const r = simulateLandingBurn(spec, law, { ...s, enableMassEstimator: DEFAULT_RETURN_PHYSICS_FLAGS.enableMassEstimator }); out[r.outcome] = (out[r.outcome] ?? 0) + 1; if (r.outcome === 'pose') { prop += r.propellantUsedKg; nP++; mx = Math.max(mx, Math.abs(r.xContactM)); } }
      console.log(`${name.padEnd(28)} posés ${String(out['pose'] ?? 0).padStart(3)}/${sc.length} (${(100 * (out['pose'] ?? 0) / sc.length).toFixed(1)} %) ergols ${(prop / Math.max(nP, 1)).toFixed(0)} kg |x| max ${mx.toFixed(1)} m  échecs ${JSON.stringify(Object.fromEntries(Object.entries(out).filter(([k]) => k !== 'pose')))}`);
    }
  }
}, 900_000);
