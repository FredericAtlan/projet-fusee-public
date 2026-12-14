import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { it } from 'vitest';
import { parseVehicleSpec } from '@projetfusee/specs';
import { simulateLandingBurn, type LandingBurnScenario } from '@projetfusee/kernel';
import { ConvexFreeTfGuidance, SpringClosedFormGuidance, VerticalHoverslamGuidance } from '@projetfusee/gnc';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
function mulberry(a: number) { return () => { a |= 0; a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }

it('AUDIT guidage : tirages neufs', () => {
  const spec = parseVehicleSpec(JSON.parse(fs.readFileSync(path.join(ROOT, 'data/vehicles/falcon9.json'), 'utf-8'))).firstStageReturn!;
  for (const [label, k] of [['enveloppe annoncée (x1)', 1.0], ['tirages durcis (x1,5)', 1.5]] as const) {
    const rnd = mulberry(20261212);
    const N = 300;
    const scen: LandingBurnScenario[] = [];
    for (let i = 0; i < N; i++) {
      const u = () => (2 * rnd() - 1) * k;
      scen.push({ x0M: 150 * u(), vx0MS: 5 * u(), windHorizontalMS: 15 * u(), massErrorFrac: 0.10 * u(), thrustErrorFrac: 0.05 * u(), dragErrorFrac: 0.15 * u() });
    }
    console.log(`\n=== ${label} : ${N} tirages joints (x0 ±150, vx0 ±5, vent ±15, masse ±10 %, poussée ±5 %, traînée ±15 %) ×${k}`);
    const mk: Record<string, () => any> = {
      'vertical 1D': () => new VerticalHoverslamGuidance(),
      'ressort (ZEM/ZEV)': () => new SpringClosedFormGuidance(),
      '« convexe » t_f libre': () => new ConvexFreeTfGuidance(),
    };
    for (const [name, make] of Object.entries(mk)) {
      const law = make();
      let nullPlan = 0, calls = 0;
      if (name.startsWith('«')) { const orig = law.compute.bind(law); law.compute = (o: any, out: any) => { orig(o, out); if (o.zM > 70) { calls++; if (law.cachedPlan === null) nullPlan++; } }; }
      const out: Record<string, number> = {}; let prop = 0, nP = 0, maxX = 0;
      for (const s of scen) { law.reset?.(); const r = simulateLandingBurn(spec, law, s); out[r.outcome] = (out[r.outcome] ?? 0) + 1; if (r.outcome === 'pose') { prop += r.propellantUsedKg; nP++; maxX = Math.max(maxX, Math.abs(r.xContactM)); } }
      console.log(`${name.padEnd(24)} posés ${String(out['pose'] ?? 0).padStart(3)}/${N} (${(100 * (out['pose'] ?? 0) / N).toFixed(1)} %)  ergols moy. ${(prop / Math.max(nP, 1)).toFixed(0)} kg  |x| max posé ${maxX.toFixed(1)} m  échecs: ${JSON.stringify(Object.fromEntries(Object.entries(out).filter(([k2]) => k2 !== 'pose')))}${calls ? `  [repli sans plan au-dessus de 70 m : ${(100 * nullPlan / calls).toFixed(1)} % des appels]` : ''}`);
    }
  }
}, 600_000);
