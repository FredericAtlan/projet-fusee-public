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
it('ablation : plan « convexe » coupé', () => {
  const spec = parseVehicleSpec(JSON.parse(fs.readFileSync(path.join(ROOT, 'data/vehicles/falcon9.json'), 'utf-8'))).firstStageReturn!;
  for (const [seed, k] of [[20261212, 1], [777, 1], [20261213, 1.5]] as const) {
    const rnd = mulberry(seed); const sc: LandingBurnScenario[] = [];
    for (let i = 0; i < 300; i++) { const u = () => (2 * rnd() - 1) * k; sc.push({ x0M: 150 * u(), vx0MS: 5 * u(), windHorizontalMS: 15 * u(), massErrorFrac: 0.10 * u(), thrustErrorFrac: 0.05 * u(), dragErrorFrac: 0.15 * u() }); }
    const res: string[] = [];
    for (const noplan of ['0', '1']) {
      process.env.AUDIT_NOPLAN = noplan;
      const law = createLandingGuidanceFromParams(DEFAULT_FALCON9_LANDING_CONVEX_PARAMS);
      let ok = 0, prop = 0, mx = 0;
      for (const s of sc) { law.reset?.(); const r = simulateLandingBurn(spec, law, { ...s, enableMassEstimator: DEFAULT_RETURN_PHYSICS_FLAGS.enableMassEstimator }); if (r.outcome === 'pose') { ok++; prop += r.propellantUsedKg; mx = Math.max(mx, Math.abs(r.xContactM)); } }
      res.push(`${noplan === '0' ? 'avec plan' : 'SANS plan (repli ZEM/ZEV + ressort)'} : ${ok}/300 posés, ergols ${(prop / ok).toFixed(0)} kg, |x| max ${mx.toFixed(1)} m`);
    }
    console.log(`tirages graine ${seed} x${k}\n   ` + res.join('\n   '));
  }
  delete process.env.AUDIT_NOPLAN;
}, 600_000);
