/**
 * Génère les données précalculées de la vitrine mobile : `apps/mobile/src/vitrine_data.json`.
 * 2 cas × 2 usages (réglages de conception par défaut, comme le banc) + la liste de la physique (FR/EN).
 * Usage : npx tsx scripts/gen_vitrine.ts
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { classifyAscent, defaultGains, defaultLanding, runAscentBench, runReturnBench, type BenchVehicleId } from '@projetfusee/analysis';
import { setLang } from '@projetfusee/specs';
import { BENCH_DATA } from '../apps/shared/bench_data.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const MAXPTS = 180;
const r = (x: number, n = 3): number => Number(x.toFixed(n));
function down<T>(a: readonly T[], idx: number[]): T[] { return idx.map((i) => a[i]!); }
function indices(n: number): number[] {
  if (n <= MAXPTS) return Array.from({ length: n }, (_, i) => i);
  return Array.from({ length: MAXPTS }, (_, i) => Math.round((i * (n - 1)) / (MAXPTS - 1)));
}

const VEH: BenchVehicleId[] = ['falcon9', 'micro'];
type Crit = { label: string; value: string; limit: string; ok: boolean };
const cases: Record<string, Record<string, unknown>> = {};

for (const veh of VEH) {
  const d = BENCH_DATA[veh];
  const crit: Record<'asc' | 'ret', { fr: Crit[]; en: Crit[] }> = { asc: { fr: [], en: [] }, ret: { fr: [], en: [] } };
  let asc: ReturnType<typeof runAscentBench> | null = null;
  let ret: ReturnType<typeof runReturnBench> | null = null;
  for (const lang of ['fr', 'en'] as const) {
    setLang(lang);
    asc = runAscentBench(d, defaultGains(veh));
    ret = runReturnBench(d, defaultLanding(veh));
    crit.asc[lang] = asc.criteria.map((c) => ({ ...c }));
    crit.ret[lang] = ret.criteria.map((c) => ({ ...c }));
  }
  setLang('fr');
  asc = runAscentBench(d, defaultGains(veh));
  ret = runReturnBench(d, defaultLanding(veh));
  const ia = indices(asc.t.length), ir = indices(ret.t.length);
  const s = ret.result;
  cases[veh] = {
    asc: {
      t: down(asc.t, ia).map((x) => r(x, 2)), altKm: down(asc.altKm, ia).map((x) => r(x)), alphaDeg: down(asc.alphaDeg, ia).map((x) => r(x, 2)), qKpa: down(asc.qKpa, ia).map((x) => r(x, 2)),
      kpis: { altKm: r(asc.kpis.altKm), speedMS: r(asc.kpis.speedMS, 1), maxAlphaDeg: r(asc.kpis.maxAlphaDeg, 2), maxQKpa: r(asc.kpis.maxQKpa, 1) },
      criteria: crit.asc, ok: asc.ok, state: classifyAscent(asc),
    },
    ret: {
      t: down(ret.t, ir).map((x) => r(x, 2)), zKm: down(ret.zKm, ir).map((x) => r(x)), vzMS: down(ret.vzMS, ir).map((x) => r(x, 1)), xM: down(ret.xM, ir).map((x) => r(x, 1)),
      thetaRad: down(ret.thetaRad, ir).map((x) => r(x, 4)), throttle: down(ret.throttle, ir).map((x) => r(x, 2)),
      summary: { outcome: s.outcome, vContactMS: r(s.vContactMS, 2), vxContactMS: r(s.vxContactMS, 2), xContactM: r(s.xContactM, 2), tiltContactDeg: r(s.tiltContactDeg, 2), propellantRemainingKg: r(s.propellantRemainingKg, 0) },
      criteria: crit.ret, ok: ret.ok,
    },
  };
}

// Liste de la physique (FR + EN) : titre, en bref, famille, niveau, page de vérification disponible.
const cat = JSON.parse(fs.readFileSync(path.join(ROOT, 'catalogue/physiques.json'), 'utf-8'));
const catEn = JSON.parse(fs.readFileSync(path.join(ROOT, 'catalogue/en/physiques.json'), 'utf-8'));
const hasVerif = (id: string): boolean => fs.existsSync(path.join(ROOT, `catalogue/verifications/${id}.json`));
const physics = cat.phenomenes.map((p: any, i: number) => ({
  id: p.id, categorie: p.categorie, niveau: p.niveau, verifie: hasVerif(p.id),
  fr: { titre: p.titre, enBref: p.en_bref }, en: { titre: catEn.phenomenes[i].titre, enBref: catEn.phenomenes[i].en_bref },
}));
const families = { fr: cat.categories, en: catEn.categories };
const levels = { fr: cat.niveaux, en: catEn.niveaux };

const out = { version: 1, cases, physics, families, levels };
const file = path.join(ROOT, 'apps/mobile/src/vitrine_data.json');
fs.writeFileSync(file, JSON.stringify(out));
console.log('écrit', path.relative(ROOT, file), (fs.statSync(file).size / 1024).toFixed(1), 'Ko');
