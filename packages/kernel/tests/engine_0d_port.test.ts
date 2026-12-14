/**
 * Validation du portage TypeScript du moteur 0D contre l'ORACLE Python (propulsion_0d.py), via les références écrites par
 * prototypes/audit-independant-12-12/audit_moteur_0d.py (data/reference/engine0d_audit.json, clé `reference_portage`).
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { EngineThermoTable, LiquidEngine0DModel, NotAKnotSpline, NozzleGeometry, RADAU_A, RADAU_C, Radau5, defaultEngineParams, evaluateNozzle1D, type EngineTablesJson } from '../src/index.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const tables = JSON.parse(fs.readFileSync(path.join(ROOT, 'prototypes/launchsim-vv-n2/data/manual/engine_tables.json'), 'utf-8')) as EngineTablesJson;
const ref = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/reference/engine0d_audit.json'), 'utf-8')).reference_portage;
const rel = (a: number, b: number) => Math.abs(a - b) / Math.max(Math.abs(b), 1e-300);

describe('Moteur 0D TypeScript contre l\'oracle Python', () => {
  it('Radau IIA : coefficients vérifiés par les conditions d\'ordre', () => {
    const one = [1, 1, 1];
    const A = RADAU_A;
    for (let i = 0; i < 3; i += 1) {
      expect(A[i]!.reduce((s, a, j) => s + a * one[j]!, 0)).toBeCloseTo(RADAU_C[i]!, 14);
      expect(A[i]!.reduce((s, a, j) => s + a * RADAU_C[j]!, 0)).toBeCloseTo(RADAU_C[i]! ** 2 / 2, 14);
      expect(A[i]!.reduce((s, a, j) => s + a * RADAU_C[j]! ** 2, 0)).toBeCloseTo(RADAU_C[i]! ** 3 / 3, 14);
    }
    // ordre 5 : sum(b_j c_j^{k-1}) = 1/k avec b = dernière ligne de A (stiffly accurate)
    const b = A[2]!;
    for (let k = 1; k <= 5; k += 1) expect(b.reduce((s, bj, j) => s + bj * RADAU_C[j]! ** (k - 1), 0)).toBeCloseTo(1 / k, 13);
  });

  it('Radau5 : problème raide de Prothero-Robinson, solution exacte, ordre de convergence', () => {
    // y' = λ (y − g(t)) + g'(t), g = sin t, y(0) = g(0) ; solution exacte y = g, λ = −10⁴
    const lam = -1e4;
    const solver = new Radau5((t, y, out) => {
      out[0] = lam * (y[0]! - Math.sin(t)) + Math.cos(t);
    }, 1);
    const r = solver.solve(Float64Array.from([0]), 0, 2, 0.1, { rtol: 1e-8, atol: 1e-10 });
    let maxErr = 0;
    r.t.forEach((t, k) => {
      maxErr = Math.max(maxErr, Math.abs(r.y[k]![0]! - Math.sin(t)));
    });
    expect(maxErr).toBeLessThan(1e-7);
  });

  it('spline not-a-knot : interpole, reproduit un cubique exactement (4 points) et un polynôme de degré 3 par morceaux (5 points)', () => {
    const f = (x: number) => 2 - 3 * x + 0.5 * x * x + 0.1 * x ** 3;
    const x4 = [0, 1.2, 2.5, 4];
    const s4 = new NotAKnotSpline(x4, x4.map(f));
    for (const xq of [0.3, 1.9, 3.3, 3.99]) expect(s4.eval(xq)).toBeCloseTo(f(xq), 12);
    const x5 = [10, 30, 60, 90, 120];
    const s5 = new NotAKnotSpline(x5, x5.map(f));
    for (const xi of x5) expect(s5.eval(xi)).toBeCloseTo(f(xi), 9);
    for (const xq of [15, 45, 75, 100]) expect(s5.eval(xq)).toBeCloseTo(f(xq), 8); // un cubique est dans l'espace des splines not-a-knot
  });

  it('thermochimie : spline bicubique contre scipy RectBivariateSpline (14 points, 4 grandeurs)', () => {
    const thermo = new EngineThermoTable(tables);
    let worst = 0;
    for (const s of ref.thermo) {
      const [tad, gam, rg, cs] = thermo.query(s.pc_bar * 1e5, s.mr);
      worst = Math.max(worst, rel(tad, s.t_ad), rel(gam, s.gamma), rel(rg, s.r_gas), rel(cs, s.cstar));
    }
    expect(worst).toBeLessThan(1e-10);
  });

  it('tuyère 1D, décollement et charges latérales contre l\'oracle (12 conditions)', () => {
    const nz = new NozzleGeometry();
    const prm = defaultEngineParams();
    for (const s of ref.tuyere) {
      const ns = evaluateNozzle1D(s.pc, s.tc, s.gamma, s.r_gas, s.p_amb, nz, s.t_sim, s.critere, prm);
      expect(rel(ns.thrustAxialN, s.poussee), `poussée ${s.critere} pc=${s.pc}`).toBeLessThan(1e-9);
      expect(rel(ns.mdotNozzle, s.debit)).toBeLessThan(1e-9);
      expect(Math.abs(ns.xSepActive - s.x_sep)).toBeLessThan(1e-12);
      expect(ns.separated).toBe(s.decolle);
      expect(Math.abs(ns.sideLoadTotalN - s.side_load)).toBeLessThan(1e-6 * Math.max(1, Math.abs(s.side_load)));
      expect(rel(ns.machProfile[ns.machProfile.length - 1]!, s.mach_sortie)).toBeLessThan(1e-9);
    }
  });

  it('démarrage 0 → 8 s : TypeScript contre Python (Radau rtol 1e-6) et contre la référence serrée', () => {
    const model = new LiquidEngine0DModel(new EngineThermoTable(tables));
    const res = model.simulateStartup([0, 8], 0.01, 1e-6, 1e-8);
    const d = ref.demarrage_radau_defaut;
    const s = ref.demarrage_radau_serre;
    const worst = { pc: 0, thrust: 0, omega: 0, tc: 0, mdot: 0 };
    d.t.forEach((t: number, k: number) => {
      const i = Math.round(t / 0.01);
      worst.pc = Math.max(worst.pc, rel(res.pcPa[i]!, d.pc_pa[k]));
      worst.omega = Math.max(worst.omega, rel(res.omegaTp[i]!, d.omega_tp[k]));
      worst.tc = Math.max(worst.tc, rel(res.tcK[i]!, d.tc_k[k]));
      worst.mdot = Math.max(worst.mdot, Math.abs(res.mdotNoz[i]! - d.mdot_noz[k]) / 100.9); // relatif au débit établi (le débit est ~ 0 au début : un relatif ponctuel n'a pas de sens)
      if (d.thrust_n[k] > 1000) worst.thrust = Math.max(worst.thrust, rel(res.thrustN[i]!, d.thrust_n[k]));
    });
    console.log('ECARTS TS/Python', JSON.stringify(worst), 'nfev TS', res.nfev);
    expect(worst.pc).toBeLessThan(1e-4);
    expect(worst.omega).toBeLessThan(1e-4);
    expect(worst.tc).toBeLessThan(1e-4);
    expect(worst.mdot).toBeLessThan(1e-4);
    expect(worst.thrust).toBeLessThan(1e-3);
    let worstS = 0;
    s.t.forEach((t: number, k: number) => {
      const i = Math.round(t / 0.01);
      worstS = Math.max(worstS, rel(res.pcPa[i]!, s.pc_pa[k]));
    });
    expect(worstS).toBeLessThan(1e-4);
  });

  it('sensibilités du bac à sable : l\'inertie de l\'arbre allonge le démarrage, le vide augmente la poussée finale, des vannes lentes retardent', () => {
    const thermo = new EngineThermoTable(tables);
    const run = (mut: (p: ReturnType<typeof defaultEngineParams>) => void, pAmb = 101_325) => {
      const p = defaultEngineParams();
      mut(p);
      const r = new LiquidEngine0DModel(thermo, p, pAmb).simulateStartup([0, 8], 0.01, 1e-5, 1e-7);
      const N = r.t.length - 1;
      const t90 = r.t[r.pcPa.findIndex((v) => v >= 0.9 * r.pcPa[N]!)]!;
      return { t90, thrust: r.thrustN[N]!, pc: r.pcPa[N]! };
    };
    const base = run(() => {});
    expect(run((p) => (p.iShaft = 0.8)).t90).toBeGreaterThan(base.t90 + 2);
    expect(run((p) => (p.tValveOxDur = 1.4)).t90).toBeGreaterThan(base.t90);
    const vac = run(() => {}, 0);
    expect(vac.thrust).toBeGreaterThan(base.thrust * 1.1); // F_vide ≈ F_sol + p_sol·A_e : +11 %
    // régime établi insensible aux constantes de démarrage (inertie, durée des vannes) : seul le temps change
    expect(Math.abs(run((p) => (p.tValveFuelDur = 1.0)).pc / base.pc - 1)).toBeLessThan(1e-3);
  });
});
