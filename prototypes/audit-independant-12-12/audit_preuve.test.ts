import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { it } from 'vitest';
import { parseVehicleSpec } from '@projetfusee/specs';
import { simulateLandingBurn, type LandingBurnScenario } from '@projetfusee/kernel';
import { createLandingGuidanceFromParams } from '@projetfusee/gnc';
import { DEFAULT_FALCON9_LANDING_CONVEX_PARAMS, DEFAULT_RETURN_PHYSICS_FLAGS } from '../src/index.js';
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
function mulberry(a: number) { return () => { a |= 0; a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }

it('PREUVE : plan « convexe » avec / sans, apparié tirage par tirage, 5 graines', () => {
  const spec = parseVehicleSpec(JSON.parse(fs.readFileSync(path.join(ROOT, 'data/vehicles/falcon9.json'), 'utf-8'))).firstStageReturn!;
  const law = createLandingGuidanceFromParams(DEFAULT_FALCON9_LANDING_CONVEX_PARAMS);
  const run = (s: LandingBurnScenario, noplan: boolean) => { process.env.AUDIT_NOPLAN = noplan ? '1' : '0'; law.reset?.(); return simulateLandingBurn(spec, law, { ...s, enableMassEstimator: DEFAULT_RETURN_PHYSICS_FLAGS.enableMassEstimator }); };
  let T = { both: 0, onlyPlan: 0, onlyNo: 0, neither: 0, pPlan: 0, pNo: 0, nPlan: 0, nNo: 0, xPlan: 0, xNo: 0 };
  console.log('graine      avec plan   sans plan   (seulement avec / seulement sans)');
  for (const seed of [11, 22, 33, 44, 55]) {
    const rnd = mulberry(seed); let a = 0, b = 0, oa = 0, ob = 0;
    for (let i = 0; i < 300; i++) {
      const u = () => 2 * rnd() - 1;
      const s: LandingBurnScenario = { x0M: 150 * u(), vx0MS: 5 * u(), windHorizontalMS: 15 * u(), massErrorFrac: 0.10 * u(), thrustErrorFrac: 0.05 * u(), dragErrorFrac: 0.15 * u() };
      const rp = run(s, false), rn = run(s, true);
      const okP = rp.outcome === 'pose', okN = rn.outcome === 'pose';
      if (okP) { a++; T.pPlan += rp.propellantUsedKg; T.nPlan++; T.xPlan += Math.abs(rp.xContactM); }
      if (okN) { b++; T.pNo += rn.propellantUsedKg; T.nNo++; T.xNo += Math.abs(rn.xContactM); }
      if (okP && okN) T.both++; else if (okP) { T.onlyPlan++; oa++; } else if (okN) { T.onlyNo++; ob++; } else T.neither++;
    }
    console.log(`${String(seed).padEnd(10)}  ${String(a).padStart(3)}/300     ${String(b).padStart(3)}/300     (${oa} / ${ob})`);
  }
  delete process.env.AUDIT_NOPLAN;
  console.log(`\nTOTAL 1500 tirages : avec plan ${T.nPlan} posés (${(T.nPlan / 15).toFixed(1)} %), sans plan ${T.nNo} posés (${(T.nNo / 15).toFixed(1)} %)`);
  console.log(`appariement : les deux posent ${T.both} ; seulement avec plan ${T.onlyPlan} ; seulement sans plan ${T.onlyNo} ; aucun ${T.neither}`);
  console.log(`ergols moyens (posés) : avec ${(T.pPlan / T.nPlan).toFixed(0)} kg, sans ${(T.pNo / T.nNo).toFixed(0)} kg ; |x| moyen au contact : avec ${(T.xPlan / T.nPlan).toFixed(2)} m, sans ${(T.xNo / T.nNo).toFixed(2)} m`);
}, 900_000);
