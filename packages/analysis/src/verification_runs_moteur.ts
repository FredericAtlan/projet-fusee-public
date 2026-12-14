/**
 * Épreuves du moteur 0D (démarrage, thermochimie, tuyère idéale, régime établi, décollement) — fiche 48.
 *
 * Le moteur 0D est un MODÈLE PYTHON (prototypes/launchsim-vv-n2/src/launchsim/physics/propulsion_0d.py) : il ne tourne pas dans le navigateur.
 * Ces épreuves combinent donc :
 *  - des calculs RECALCULÉS ICI en TypeScript, indépendants du modèle (relations isentropiques, relation aire-Mach par bissection, formules imprimées) ;
 *  - des mesures PRÉCALCULÉES par prototypes/audit-independant-12-12/audit_moteur_0d.py (data/reference/engine0d_audit.json : intégrations avec
 *    d'autres méthodes, état final, conservation), dont l'empreinte du modèle et de la table d'entrée est enregistrée et vérifiée par un test.
 * Les données doivent être enregistrées avant l'exécution (`registerEngineData`) : le navigateur le fait par import JSON, les tests Node par lecture.
 */
import { EngineThermoTable, LiquidEngine0DModel, computeThroatMdot, softPos, smoothClamp, type EngineTablesJson, type StartupResult } from '@projetfusee/kernel';
import type { VerifChart, VerifResult, VerifRow } from './verification_runs.js';
import { RL10_PC, RL10_PUMP, SSME_PC, SSME_PUMP, timeToFraction } from './references_moteur_mesures.js';

export interface EngineData {
  readonly tables: {
    cea: { pc_bar: number[]; mr: number[]; Tc_K: number[][]; gamma_chamber: number[][]; mol_wt_g_mol: number[][]; cstar_m_s: number[][]; expansion_ratio: number };
  };
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  readonly audit: any;
  readonly propTable: {
    steady_state: { pc_ss_pa: number; thrust_sl_ss_n: number; thrust_vac_ss_n: number; mdot_ss_kg_s: number; area_exit_m2: number; p_sl_pa: number; t_regime_s: number };
    startup_table: { dt_s: number; t_s: number[]; thrust_sl_n: number[] };
  };
}

let data: EngineData | null = null;
let simCache: Map<string, { model: LiquidEngine0DModel; res: StartupResult; ms: number }> = new Map();
export function registerEngineData(d: EngineData): void {
  data = d;
  simCache = new Map();
}
/** Simulation TypeScript du démarrage (mise en cache : une même épreuve ne la refait pas à chaque appel). */
function simulate(rtol: number, atol: number): { model: LiquidEngine0DModel; res: StartupResult; ms: number } {
  const key = `${rtol}/${atol}`;
  let hit = simCache.get(key);
  if (!hit) {
    const t0 = performance.now();
    const model = new LiquidEngine0DModel(new EngineThermoTable(get().tables as unknown as EngineTablesJson));
    const res = model.simulateStartup([0, 8], 0.01, rtol, atol);
    hit = { model, res, ms: performance.now() - t0 };
    simCache.set(key, hit);
  }
  return hit;
}
const get = (): EngineData => {
  if (!data) throw new Error('données du moteur 0D non enregistrées');
  return data;
};

const sci = (v: number, d = 3) => (Number.isFinite(v) ? v.toExponential(d) : String(v));
const R_UNIV = 8314.462618; // J/(kmol·K), CODATA 2018
const G0 = 9.80665;

function rowMax(label: string, measured: number, limit: number, unit: string, reference?: string): VerifRow {
  const ok = Math.abs(measured) <= limit;
  const margin = Math.abs(measured) > 0 ? limit / Math.abs(measured) : Infinity;
  return {
    label,
    value: `${sci(measured)} ${unit}`.trim(),
    reference,
    tolerance: `≤ ${sci(limit, 1)} ${unit}`.trim(),
    margin: Number.isFinite(margin) ? `×${margin >= 100 ? margin.toExponential(1) : margin.toFixed(1)}` : '∞',
    verdict: ok ? 'pass' : 'fail',
  };
}

function toCsv(charts: VerifChart[], rows: VerifRow[]): string {
  const lines: string[] = ['# lignes', 'label;valeur;reference;tolerance;marge;verdict'];
  for (const r of rows) lines.push([r.label, r.value, r.reference ?? '', r.tolerance ?? '', r.margin ?? '', r.verdict].join(';'));
  for (const c of charts) {
    lines.push('', `# ${c.title}`, `${c.xLabel};${c.series.map((s) => s.name).join(';')}`);
    const n = Math.max(...c.series.map((s) => s.x.length));
    for (let i = 0; i < n; i += 1) lines.push([c.series[0]!.x[i] ?? '', ...c.series.map((s) => s.y[i] ?? '')].join(';'));
  }
  return lines.join('\n');
}

function finish(id: string, t0: number, rows: VerifRow[], charts: VerifChart[], steps: string[] = [], echecDocumente?: string): VerifResult {
  const pass = rows.every((r) => r.verdict !== 'fail');
  return { id, rows, charts, steps, pass, echecDocumente: pass ? undefined : echecDocumente, ms: Math.round(performance.now() - t0), csv: toCsv(charts, rows) };
}

// ------------------------------------------------------------------------------------------ relations isentropiques (écrites ici)
/** c* = √(γ R T_c) / (γ (2/(γ+1))^((γ+1)/(2(γ−1)))) : débit bloqué au col (relation isentropique standard). */
export function cstarIdeal(gamma: number, rGas: number, tC: number): number {
  return Math.sqrt(gamma * rGas * tC) / (gamma * (2 / (gamma + 1)) ** ((gamma + 1) / (2 * (gamma - 1))));
}
function areaRatioOfMach(m: number, g: number): number {
  return (1 / m) * ((2 / (g + 1)) * (1 + 0.5 * (g - 1) * m * m)) ** ((g + 1) / (2 * (g - 1)));
}
/** Branche supersonique de la relation aire-Mach par bissection. */
export function machFromAreaRatio(eps: number, g: number): number {
  let lo = 1 + 1e-12;
  let hi = 30;
  for (let i = 0; i < 200; i += 1) {
    const mid = 0.5 * (lo + hi);
    if (areaRatioOfMach(mid, g) < eps) lo = mid;
    else hi = mid;
  }
  return 0.5 * (lo + hi);
}

// ------------------------------------------------------------------------------------------------------ thermochimie (grille)
function runThermo(): VerifResult {
  const t0 = performance.now();
  const { tables, audit } = get();
  const c = tables.cea;
  const rows: VerifRow[] = [];
  let minR = Infinity;
  let maxR = -Infinity;
  const series: { name: string; x: number[]; y: number[]; markers?: boolean }[] = [];
  c.mr.forEach((m, j) => series.push({ name: `MR ${m}`, x: [], y: [], markers: true }));
  c.pc_bar.forEach((pc, i) => {
    c.mr.forEach((m, j) => {
      const rGas = R_UNIV / c.mol_wt_g_mol[i]![j]!;
      const ideal = cstarIdeal(c.gamma_chamber[i]![j]!, rGas, c.Tc_K[i]![j]!);
      const ratio = c.cstar_m_s[i]![j]! / ideal;
      minR = Math.min(minR, ratio);
      maxR = Math.max(maxR, ratio);
      series[j]!.x.push(pc);
      series[j]!.y.push(ratio);
    });
  });
  rows.push({ label: 'Grille thermochimique du modèle : 5 pressions × 4 rapports de mélange, saisie À LA MAIN (T_c, γ, masse molaire, c*)', value: `${c.pc_bar.length * c.mr.length} points ; pc ${c.pc_bar[0]} à ${c.pc_bar[c.pc_bar.length - 1]} bar, MR ${c.mr[0]} à ${c.mr[c.mr.length - 1]}, ε = ${c.expansion_ratio}`, reference: 'le fichier se déclare « saisi à la main, non généré par RocketCEA/CoolProp » ; valeurs d\'ordre de grandeur LOX/CH₄ (Sutton & Biblarz, non ouvert)', verdict: 'info' });
  rows.push(rowMax('Constante universelle R du modèle contre CODATA 2018 (8314,462618 J/(kmol·K)), écart relatif', audit.r_universel.modele / audit.r_universel.codata_2018 - 1, 1e-12, '(relatif)'));
  rows.push(rowMax('Cohérence interne : c* tabulé contre c* isentropique de (T_c, γ, M) calculé ici, écart relatif maximal sur 20 points', Math.max(maxR - 1, 1 - minR), 0.03, '(relatif)', `rapport c*_tab / c*_idéal de ${minR.toFixed(4)} à ${maxR.toFixed(4)} : la grille est auto-cohérente à ±2,3 %, ce qui est l'ordre de grandeur de l'écart entre un c* d'équilibre et le c* isentropique de mêmes T_c, γ, M ; tolérance 3 %`));
  rows.push({ label: 'Usage de c* dans le modèle', value: 'le c* tabulé n\'est PAS utilisé par les équations du moteur', reference: 'le modèle calcule le débit au col depuis (p_c, T_c, γ, R) : voir l\'épreuve du régime établi', verdict: 'info' });
  const charts: VerifChart[] = [{ title: 'Grille thermochimique : c* tabulé / c* isentropique de (T_c, γ, M)', xLabel: 'p_c [bar]', yLabel: 'rapport', series: series.map((s) => ({ ...s })) }];
  return finish('mot-thermochimie', t0, rows, charts);
}

// ------------------------------------------------------------------------------------------------------- tuyère idéale
function runIdealNozzle(): VerifResult {
  const t0 = performance.now();
  const { audit, propTable } = get();
  const a = audit.identites_etat_final;
  const tuy = audit.tuyere_isentropique;
  const rows: VerifRow[] = [];
  const g = a.gamma as number;
  const eps = a.rapport_detente as number;
  const me = machFromAreaRatio(eps, g);
  const pc = a.pc_pa as number;
  const tc = a.tc_k as number;
  const te = tc / (1 + 0.5 * (g - 1) * me * me);
  const pe = pc * (1 + 0.5 * (g - 1) * me * me) ** (-g / (g - 1));
  const ve = me * Math.sqrt(g * a.r_gas * te);
  const mdot = a.debit_col as number;
  const aE = a.aire_sortie_m2 as number;
  const lam = tuy.facteur_divergence as number;
  const fVac = lam * mdot * ve + pe * aE;
  const fSl = fVac - propTable.steady_state.p_sl_pa * aE;
  rows.push({ label: `Tuyère idéale recalculée ici à l'état établi du modèle : p_c = ${(pc / 1e5).toFixed(2)} bar, T_c = ${tc.toFixed(1)} K, γ = ${g.toFixed(4)}, ε = ${eps}`, value: `M_e = ${me.toFixed(4)} ; p_e = ${(pe / 1e5).toFixed(3)} bar ; v_e = ${ve.toFixed(1)} m/s`, reference: 'bissection de la relation aire-Mach (le modèle emploie un Newton) ; relations isentropiques standard', verdict: 'info' });
  rows.push(rowMax('Mach de sortie : bissection ici contre le Newton du modèle, écart relatif', me / tuy.mach_sortie_modele - 1, 1e-9, '(relatif)'));
  rows.push(rowMax('Poussée du vide λ·ṁ·v_e + p_e·A_e (calculée ici) contre la table exportée, écart relatif', fVac / propTable.steady_state.thrust_vac_ss_n - 1, 1e-7, '(relatif)', `λ = ${lam.toFixed(5)} = ½(1 + cos 19°) : facteur de divergence d'une tuyère en cloche (hypothèse du modèle)`));
  rows.push(rowMax('Poussée au niveau de la mer (F_vide − p_sol·A_e) contre la table exportée, écart relatif', fSl / propTable.steady_state.thrust_sl_ss_n - 1, 1e-7, '(relatif)'));
  rows.push(rowMax('Poussée au niveau de la mer calculée par le modèle (décollement compris) contre la valeur isentropique sans décollement, écart relatif', tuy.poussee_sol_modele_n / fSl - 1, 1e-7, '(relatif)', `le modèle ne détecte aucun décollement au sol à pleine puissance (p_c/p_a = ${(pc / 101325).toFixed(0)}, p_e/p_a = ${(pe / 101325).toFixed(2)}) : cohérent avec le critère de Schmucker (p_e/p_a ≥ ${(Math.max(1.88 * me - 1, 0.15) ** -0.64).toFixed(2)})`));
  const cf = fVac / (pc * (a.aire_col_m2 as number));
  rows.push({ label: 'Coefficient de poussée du vide C_F et impulsions spécifiques', value: `C_F = ${cf.toFixed(4)} ; Isp vide = ${(fVac / (mdot * G0)).toFixed(1)} s ; Isp sol = ${(fSl / (mdot * G0)).toFixed(1)} s`, reference: 'moteur « générique » de 291,8 kN au sol : pas le Merlin ni le Raptor ; aucune donnée de moteur réel n\'a été confrontée', verdict: 'info' });
  rows.push(rowMax('Identité F_vide − F_sol = p_sol·A_e de la table, écart relatif', (propTable.steady_state.thrust_vac_ss_n - propTable.steady_state.thrust_sl_ss_n) / (propTable.steady_state.p_sl_pa * propTable.steady_state.area_exit_m2) - 1, 1e-9, '(relatif)', 'la table dérive F_vide de F_sol par cette identité : elle ne la teste pas, c\'est la ligne précédente qui teste le modèle'));
  const charts: VerifChart[] = [
    {
      title: 'Poussée selon la pression ambiante (régime établi, tuyère idéale)',
      xLabel: 'p ambiante [kPa]',
      yLabel: 'poussée [kN]',
      series: [{ name: 'F = F_vide − p·A_e', x: [0, 20, 40, 60, 80, 101.325], y: [0, 20, 40, 60, 80, 101.325].map((p) => (fVac - p * 1000 * aE) / 1000), markers: true }],
    },
  ];
  return finish('mot-tuyere-ideale', t0, rows, charts);
}

// ----------------------------------------------------------------------------------------------------------- régime établi (EN DIRECT)
function runSteady(): VerifResult {
  const t0 = performance.now();
  const { audit } = get();
  const { model, res, ms } = simulate(1e-6, 1e-8);
  const p = model.params;
  const thermo = model.thermo;
  const N = res.t.length - 1;
  const rhoC = res.rhoC[N]!;
  const rhoU = res.rhoUC[N]!;
  const mox = res.mdotOx[N]!;
  const mfu = res.mdotFuel[N]!;
  const om = res.omegaTp[N]!;
  const yox = res.yOx[N]!;
  const pAmb = model.pAmb;
  const yoxS = smoothClamp(yox, 0.45, 0.9, 0.01);
  const mr = yoxS / (1 - yoxS);
  const gEst = thermo.query(Math.max(0.15 * rhoU, pAmb), mr)[1];
  const pcEst = Math.max((gEst - 1) * rhoU, 0.5 * pAmb);
  const [tAd, gamma, rGas, cstarTab] = thermo.query(pcEst, mr);
  const pc = Math.max((gamma - 1) * rhoU, 0.5 * pAmb);
  const tc = Math.max(pc / (Math.max(rhoC, 0.05) * rGas), 220);
  const aT = p.nozzle.areaThroat;
  const mdotIn = mox + mfu;
  const mdotNoz = computeThroatMdot(pc, tc, gamma, rGas, pAmb, aT);
  const cstarImp = (pc * aT) / mdotNoz;
  const cstarIdeal0 = cstarIdeal(gamma, rGas, tc);
  const wPos = softPos(om, 2);
  const dpOx = softPos(p.kPumpOx * wPos ** 2, 1e3);
  const dpFu = softPos(p.kPumpFuel * wPos ** 2, 1e3);
  const pHyd = (Math.max(mox, 0) * dpOx) / thermo.rhoOx + (Math.max(mfu, 0) * dpFu) / thermo.rhoFuel;
  const tauPump = pHyd / (p.etaPump * Math.max(wPos, 50));
  const tauTurb = p.kTurbPc * softPos(pc - pAmb, 2e3) * softPos(1 - wPos / p.omegaRunaway, 0.02);
  const shaft = (tauTurb - tauPump - p.bShaft * om) / tauTurb;
  const dpAvail = p.pTankOx + p.kPumpOx * wPos ** 2 - pc;
  const lossOx = (p.rHydOxOpen * mox * Math.abs(mox)) / (2 * thermo.rhoOx);
  const lossFu = (p.rHydFuelOpen * mfu * Math.abs(mfu)) / (2 * thermo.rhoFuel);
  const yEnd = Float64Array.from([rhoC, rhoU, mox, mfu, om, yox]);
  const f = new Float64Array(6);
  model.rhs(8, yEnd, f);
  let resid = 0;
  for (let i = 0; i < 6; i += 1) resid = Math.max(resid, Math.abs(f[i]!) / Math.max(Math.abs(yEnd[i]!), 1e-6));
  // conservation de la masse sur le démarrage : Δ(ρ_c V) contre ∫(ṁ_entrant − ṁ_col)dt (trapèzes, 10 ms)
  let integ = 0;
  let injected = 0;
  for (let i = 1; i <= N; i += 1) {
    const a0 = Math.max(res.mdotOx[i - 1]! + res.mdotFuel[i - 1]!, 0);
    const a1 = Math.max(res.mdotOx[i]! + res.mdotFuel[i]!, 0);
    integ += 0.5 * (a0 - res.mdotNoz[i - 1]! + (a1 - res.mdotNoz[i]!)) * 0.01;
    injected += 0.5 * (a0 + a1) * 0.01;
  }
  const dm = (res.rhoC[N]! - res.rhoC[0]!) * p.vChamber;
  const rows: VerifRow[] = [];
  rows.push({ label: 'État à 8 s du démarrage — simulation TypeScript EN DIRECT (Radau IIA d\'ordre 5, rtol 10⁻⁶)', value: `p_c = ${(pc / 1e5).toFixed(2)} bar ; T_c = ${tc.toFixed(1)} K ; MR = ${mr.toFixed(3)} ; ṁ = ${mdotNoz.toFixed(2)} kg/s ; ω = ${om.toFixed(0)} rad/s`, reference: `calculé dans ce navigateur en ${ms.toFixed(0)} ms (${res.nfev} évaluations du second membre) ; l'oracle Python donne p_c = ${(audit.identites_etat_final.pc_pa / 1e5).toFixed(2)} bar`, verdict: 'info' });
  rows.push(rowMax('Bilan de masse : (ṁ entrant − ṁ au col)/ṁ', (mdotIn - mdotNoz) / mdotNoz, 1e-5, '(relatif)', 'au régime établi, ce qui entre dans la chambre sort par le col'));
  rows.push(rowMax('Débit bloqué : c* implicite p_c·A_t/ṁ contre c* isentropique de (T_c, γ, R) recalculé ici', cstarImp / cstarIdeal0 - 1, 1e-7, '(relatif)', `c* = ${cstarImp.toFixed(2)} m/s`));
  rows.push(rowMax('Énergie : T_c/T_ad contre 1 − q_paroi (3 % de pertes thermiques), écart', tc / tAd - (1 - p.qWallFrac), 1e-6, '', `T_ad = ${tAd.toFixed(1)} K issue de la grille ; T_c = ${tc.toFixed(1)} K`));
  rows.push({ label: 'c* effectif du modèle contre le c* de la grille interpolée', value: `${(cstarImp / cstarTab).toFixed(4)} (c* effectif ${cstarImp.toFixed(1)} m/s contre ${cstarTab.toFixed(1)} m/s)`, reference: 'le modèle est 3,0 % sous la grille : 1,5 % par les 3 % de pertes thermiques (c* ∝ √T) et 1,5 % parce que le c* de la grille est 1,5 % au-dessus du c* isentropique de ses propres T_c, γ, M ; ce n\'est pas un défaut, c\'est un rendement de combustion implicite de 97 %', verdict: 'info' });
  rows.push(rowMax('Arbre de turbopompe : (couple turbine − couple pompe − frottement)/couple turbine', shaft, 1e-3, '(relatif)', 'régime établi à 8 s : l\'arbre n\'accélère plus'));
  rows.push(rowMax('Hydraulique oxydant : (ΔP disponible − pertes de vanne)/ΔP', (dpAvail - lossOx) / dpAvail, 1e-5, '(relatif)'));
  rows.push(rowMax('Hydraulique méthane : (ΔP disponible − pertes de vanne)/ΔP', (p.pTankFuel + p.kPumpFuel * wPos ** 2 - pc - lossFu) / (p.pTankFuel + p.kPumpFuel * wPos ** 2 - pc), 1e-5, '(relatif)'));
  rows.push(rowMax('Point fixe : résidu relatif maximal du second membre à 8 s (par seconde)', resid, 1e-3, '(relatif/s)', 'à 8 s le modèle varie encore de 10⁻⁴ de lui-même par seconde : un régime établi à 10⁻⁴ près'));
  rows.push(rowMax('Conservation de la masse sur tout le transitoire : (∫(ṁ entrant − ṁ au col)dt − Δ(ρ_c·V))/masse injectée', (integ - dm) / injected, 1e-4, '(relatif)', `masse injectée ${injected.toFixed(1)} kg ; quadrature trapézoïdale à 10 ms ; écart ${((integ - dm) * 1000).toFixed(1)} g`));
  let t50 = NaN;
  let t90 = NaN;
  let t99 = NaN;
  let pcMax = 0;
  for (let i = 0; i <= N; i += 1) {
    pcMax = Math.max(pcMax, res.pcPa[i]!);
    if (Number.isNaN(t50) && res.pcPa[i]! >= 0.5 * res.pcPa[N]!) t50 = res.t[i]!;
    if (Number.isNaN(t90) && res.pcPa[i]! >= 0.9 * res.pcPa[N]!) t90 = res.t[i]!;
    if (Number.isNaN(t99) && res.pcPa[i]! >= 0.99 * res.pcPa[N]!) t99 = res.t[i]!;
  }
  rows.push({ label: 'Chronologie du démarrage (information)', value: `50 % de p_c à ${t50.toFixed(2)} s ; 90 % à ${t90.toFixed(2)} s ; 99 % à ${t99.toFixed(2)} s ; dépassement ${((pcMax / res.pcPa[N]! - 1) * 100).toFixed(1)} %`, reference: 'durées déterminées par des constantes non sourcées (inertie de l\'arbre 0,38 kg·m², couple du démarreur, séquence des vannes) : aucune mesure de moteur réel ne les confirme', verdict: 'info' });
  const step = 10;
  const tt: number[] = [];
  const pcB: number[] = [];
  const th: number[] = [];
  const mi: number[] = [];
  const mo: number[] = [];
  for (let i = 0; i <= N; i += step) {
    tt.push(res.t[i]!);
    pcB.push(res.pcPa[i]! / 1e5);
    th.push(res.thrustN[i]! / 1e3);
    mi.push(res.mdotOx[i]! + res.mdotFuel[i]!);
    mo.push(res.mdotNoz[i]!);
  }
  const charts: VerifChart[] = [
    { title: 'Démarrage : pression de chambre (TypeScript, en direct)', xLabel: 't [s]', yLabel: 'p_c [bar]', series: [{ name: 'p_c', x: tt, y: pcB }] },
    { title: 'Démarrage : poussée au niveau de la mer', xLabel: 't [s]', yLabel: 'poussée [kN]', series: [{ name: 'poussée', x: tt, y: th }] },
    { title: 'Démarrage : débits entrant et au col', xLabel: 't [s]', yLabel: 'débit [kg/s]', series: [{ name: 'entrant', x: tt, y: mi }, { name: 'au col', x: tt, y: mo, dashed: true }] },
  ];
  return finish('mot-regime-etabli', t0, rows, charts);
}

// ------------------------------------------------------------------------------------------ intégrateur et PORTAGE (EN DIRECT)
function runIntegrator(): VerifResult {
  const t0 = performance.now();
  const { audit, propTable } = get();
  const dflt = simulate(1e-6, 1e-8);
  const fine = simulate(1e-9, 1e-11);
  const N = dflt.res.t.length - 1;
  const rel = (a: Float64Array, b: Float64Array, floorFrac = 1e-3) => {
    let m = 0;
    let mx = 0;
    for (let i = 0; i <= N; i += 1) mx = Math.max(mx, Math.abs(b[i]!));
    for (let i = 0; i <= N; i += 1) m = Math.max(m, Math.abs(a[i]! - b[i]!) / Math.max(Math.abs(b[i]!), floorFrac * mx));
    return m;
  };
  const rows: VerifRow[] = [];
  rows.push({ label: 'Démarrage 0 → 8 s intégré EN DIRECT par un Radau IIA d\'ordre 5 écrit en TypeScript (doublement de pas, jacobien numérique)', value: `rtol 10⁻⁶ : ${dflt.res.nfev} évaluations en ${dflt.ms.toFixed(0)} ms ; rtol 10⁻⁹ : ${fine.res.nfev} évaluations en ${fine.ms.toFixed(0)} ms`, reference: 'système raide (turbopompe, conduites) : seul un schéma implicite convient ; le solveur est validé séparément sur le problème raide de Prothero-Robinson (solution exacte)', verdict: 'info' });
  rows.push(rowMax('Radau TypeScript rtol 10⁻⁶ contre rtol 10⁻⁹ : p_c, écart relatif maximal sur 8 s', rel(dflt.res.pcPa, fine.res.pcPa), 1e-5, '(relatif)', 'auto-convergence : réduire la tolérance de 1000 fois ne change pas le résultat'));
  rows.push(rowMax('Radau TypeScript rtol 10⁻⁶ contre rtol 10⁻⁹ : poussée', rel(dflt.res.thrustN, fine.res.thrustN), 1e-3, '(relatif)'));
  rows.push(rowMax('Radau TypeScript rtol 10⁻⁶ contre rtol 10⁻⁹ : vitesse de l\'arbre', rel(dflt.res.omegaTp, fine.res.omegaTp), 1e-5, '(relatif)'));
  // recoupement avec l'oracle Python (valeurs de référence enregistrées)
  const ref = audit.reference_portage.demarrage_radau_defaut;
  const refS = audit.reference_portage.demarrage_radau_serre;
  const worst = { pc: 0, thrust: 0, omega: 0, tc: 0 };
  ref.t.forEach((t: number, k: number) => {
    const i = Math.round(t / 0.01);
    worst.pc = Math.max(worst.pc, Math.abs(dflt.res.pcPa[i]! / ref.pc_pa[k] - 1));
    worst.omega = Math.max(worst.omega, Math.abs(dflt.res.omegaTp[i]! - ref.omega_tp[k]) / Math.max(Math.abs(ref.omega_tp[k]), 3)); // plancher de 3 rad/s (1e-3 du régime établi) : ω vaut 0 à t = 0
    worst.tc = Math.max(worst.tc, Math.abs(dflt.res.tcK[i]! / ref.tc_k[k] - 1));
    if (ref.thrust_n[k] > 1000) worst.thrust = Math.max(worst.thrust, Math.abs(dflt.res.thrustN[i]! / ref.thrust_n[k] - 1));
  });
  let worstS = 0;
  refS.t.forEach((t: number, k: number) => {
    worstS = Math.max(worstS, Math.abs(fine.res.pcPa[Math.round(t / 0.01)]! / refS.pc_pa[k] - 1));
  });
  rows.push(rowMax('PORTAGE — pression de chambre : TypeScript (rtol 10⁻⁶) contre l\'oracle Python (Radau rtol 10⁻⁶), 81 instants de 0 à 8 s', worst.pc, 1e-4, '(relatif)', 'deux implémentations indépendantes de l\'intégrateur et de la spline sur les mêmes équations'));
  rows.push(rowMax('PORTAGE — poussée au niveau de la mer', worst.thrust, 1e-3, '(relatif)', 'au-dessus de 1 kN'));
  rows.push(rowMax('PORTAGE — vitesse de l\'arbre de turbopompe', worst.omega, 1e-4, '(relatif)'));
  rows.push(rowMax('PORTAGE — température de chambre', worst.tc, 1e-4, '(relatif)'));
  rows.push(rowMax('PORTAGE — TypeScript serré (rtol 10⁻⁹) contre Python serré (rtol 10⁻¹⁰) : pression de chambre', worstS, 1e-5, '(relatif)', 'la meilleure estimation de chaque côté : l\'écart restant est celui de la spline et des fonctions élémentaires'));
  // spline thermochimique : même test en direct
  const thermo = new EngineThermoTable(get().tables as unknown as EngineTablesJson);
  let worstT = 0;
  for (const smp of audit.reference_portage.thermo) {
    const [tad, gam, rg, cs] = thermo.query(smp.pc_bar * 1e5, smp.mr);
    worstT = Math.max(worstT, Math.abs(tad / smp.t_ad - 1), Math.abs(gam / smp.gamma - 1), Math.abs(rg / smp.r_gas - 1), Math.abs(cs / smp.cstar - 1));
  }
  rows.push(rowMax('PORTAGE — spline bicubique thermochimique contre scipy RectBivariateSpline (14 points dont 4 hors grille, 4 grandeurs)', worstT, 1e-10, '(relatif)', 'la spline « not-a-knot » écrite ici reproduit l\'interpolation de FITPACK'));
  // table exportée (celle que lit le noyau) contre la simulation TypeScript
  const tt = propTable.startup_table.t_s;
  const ft = propTable.startup_table.thrust_sl_n;
  let worstTab = 0;
  let nChecked = 0;
  for (let i = 0; i <= N && i < tt.length; i += 1) {
    if (dflt.res.thrustN[i]! > 1000) {
      worstTab = Math.max(worstTab, Math.abs(ft[i]! / dflt.res.thrustN[i]! - 1));
      nChecked += 1;
    }
  }
  rows.push(rowMax(`Table de démarrage exportée (utilisée par le noyau) contre la simulation TypeScript en direct : poussée, écart relatif maximal (${nChecked} instants)`, worstTab, 1e-3, '(relatif)', 'la table (produite par l\'oracle Python) est à jour et le noyau pourrait la régénérer lui-même'));
  const charts: VerifChart[] = [
    { title: 'Poussée : simulation TypeScript en direct et table exportée', xLabel: 't [s]', yLabel: 'poussée [kN]', series: [{ name: 'TypeScript (direct)', x: Array.from(dflt.res.t).filter((_, i) => i % 10 === 0), y: Array.from(dflt.res.thrustN).filter((_, i) => i % 10 === 0).map((v) => v / 1000) }, { name: 'table exportée (Python)', x: Array.from(dflt.res.t).filter((_, i) => i % 10 === 0), y: Array.from(dflt.res.t).filter((_, i) => i % 10 === 0).map((_, k) => ft[Math.min(k * 10, ft.length - 1)]! / 1000), dashed: true }] },
  ];
  return finish('mot-integrateur', t0, rows, charts);
}

// -------------------------------------------------------------------------------------------------------------- décollement
function runSeparation(): VerifResult {
  const t0 = performance.now();
  const { audit } = get();
  const c = audit.criteres_decollement;
  const rows: VerifRow[] = [];
  let worstSch = 0;
  let worstKb = 0;
  c.mach.forEach((m: number, i: number) => {
    const printed = Math.max(1.88 * Math.max(m, 1.05) - 1, 0.15) ** -0.64; // éq. (11) de TM-77396, p. 38
    worstSch = Math.max(worstSch, Math.abs(c.modele.schmucker[i] / printed - 1));
    const kb = 0.667 * c.npr ** -0.2; // éq. (10)
    worstKb = Math.max(worstKb, Math.abs(c.modele.kalt_badal[i] / kb - 1));
  });
  rows.push({ label: 'Critères de décollement : valeurs du modèle contre les formules IMPRIMÉES dans NASA TM-77396 (Schmucker, 1984), pages 37 et 38', value: 'Schmucker : p_s/p_a = (1,88·M_s − 1)^−0,64 (éq. 11) ; Kalt-Bendall : 0,667·(p_c/p_a)^−0,2 (éq. 10) ; Summerfield : 0,4 (éq. 7)', reference: 'texte du PDF lu (couche de texte OCR) ; le −0,64 de l\'éq. (11) apparaît « 0064 » dans l\'OCR : lu sur le contexte et l\'accord exact avec le modèle', verdict: 'info' });
  rows.push(rowMax('Schmucker : modèle contre éq. (11), écart relatif maximal sur 8 nombres de Mach (1,5 à 5)', worstSch, 1e-12, '(relatif)'));
  rows.push(rowMax('Kalt-Bendall : modèle (2/3) contre éq. (10) (0,667), écart relatif', worstKb, 1e-3, '(relatif)', 'le modèle écrit 2/3 au lieu de 0,667 : 5×10⁻⁴'));
  rows.push({ label: 'Summerfield : constante du modèle contre le rapport', value: `modèle ${c.summerfield_modele} ; rapport ${c.summerfield_imprime_tm77396_p37}`, reference: 'écart de la constante (0,35 contre 0,4). Le rapport donne 0,4 comme valeur indicative à bas p_c/p_a et précise qu\'elle décroît à plus haute pression. Sans effet par défaut : le critère par défaut du modèle est la moyenne Schmucker-Stark, Summerfield n\'est utilisé que s\'il est choisi', verdict: 'info' });
  rows.push({ label: 'Stark : π/(3M) borné à 0,95', value: 'non vérifié', reference: 'l\'article de Stark (DLR) n\'a pas été ouvert ; ce critère entre pour moitié dans le critère par défaut (moyenne avec Schmucker)', verdict: 'info' });
  let worstPos = 0;
  audit.position_decollement.forEach((p: { x_sep_modele_m: number; x_sep_reference_m: number }) => {
    worstPos = Math.max(worstPos, Math.abs(p.x_sep_modele_m - p.x_sep_reference_m));
  });
  rows.push(rowMax('Position du décollement (critère de Schmucker) : modèle contre un algorithme indépendant (Mach de chaque station par bissection), 5 pressions de 4 à 60 bar', worstPos, 1e-9, 'm', 'décollement à 0,07 m du col pour 4 bar, 0,76 m pour 30 bar, aucun à 60 bar'));
  const ct = audit.contour_tuyere;
  rows.push(rowMax('Contour (courbe de Bézier d\'ordre 2 de type Rao) : rapport d\'aire à la sortie contre ε demandé', ct.rapport_aire_sortie / ct.rapport_detente_demande - 1, 1e-12, '(relatif)'));
  rows.push(rowMax('Contour : rayon de sortie contre r_col·√ε', ct.rayon_sortie_m / ct.rayon_sortie_attendu_m - 1, 1e-12, '(relatif)'));
  rows.push({ label: 'Contour : angles aux extrémités', value: `entrée ${ct.pente_initiale_deg.toFixed(2)}° (demandé ${ct.theta_n_demande_deg}°) ; sortie ${ct.pente_finale_deg.toFixed(2)}° (demandé ${ct.theta_e_demande_deg}°)`, reference: 'écarts de 0,4° et 0,04° : la courbe discrétisée en 80 stations (différences finies) ; sans importance pour la poussée', verdict: 'info' });
  rows.push({ label: 'Charges latérales (side-loads) FSS/RSS', value: `pic de ${audit.chronologie.pic_charge_laterale_n.toFixed(0)} N pendant le démarrage`, reference: 'amplitudes fixées par des coefficients empiriques non sourcés (0,08 ; 0,14 ; 0,032 ; fréquence 14,5 Hz ; Östlund et Dumnov non ouverts) : AUCUNE confrontation', verdict: 'info' });
  const xs = audit.position_decollement.map((p: { pc_bar: number }) => p.pc_bar);
  const charts: VerifChart[] = [{ title: 'Position du décollement dans le divergent selon p_c (p_a = 101 kPa)', xLabel: 'p_c [bar]', yLabel: 'x depuis le col [m]', series: [{ name: 'modèle', x: xs, y: audit.position_decollement.map((p: { x_sep_modele_m: number }) => p.x_sep_modele_m), markers: true }, { name: 'algorithme indépendant', x: xs, y: audit.position_decollement.map((p: { x_sep_reference_m: number }) => p.x_sep_reference_m), dashed: true }], note: '1,05 m = longueur de la tuyère : pas de décollement.' }];
  return finish('mot-decollement', t0, rows, charts);
}

// ----------------------------------------------------------------------------------------------------------- calcul à la main
function runHand(): VerifResult {
  const t0 = performance.now();
  const { audit, propTable } = get();
  const a = audit.identites_etat_final;
  const g = a.gamma as number;
  const rG = a.r_gas as number;
  const tc = a.tc_k as number;
  const at = a.aire_col_m2 as number;
  const cs = cstarIdeal(g, rG, tc);
  const mdot = (a.pc_pa * at) / cs;
  const me = machFromAreaRatio(a.rapport_detente, g);
  const pe = a.pc_pa * (1 + 0.5 * (g - 1) * me * me) ** (-g / (g - 1));
  const te = tc / (1 + 0.5 * (g - 1) * me * me);
  const ve = me * Math.sqrt(g * rG * te);
  const lam = audit.tuyere_isentropique.facteur_divergence;
  const fVac = lam * mdot * ve + pe * a.aire_sortie_m2;
  const steps = [
    String.raw`\text{État établi : } p_c=${(a.pc_pa / 1e5).toFixed(2)}\ \text{bar},\ T_c=${tc.toFixed(1)}\ \text{K},\ \gamma=${g.toFixed(4)},\ R=${rG.toFixed(2)}\ \text{J/(kg·K)},\ A_t=${at.toFixed(5)}\ \text{m}^2`,
    String.raw`c^*=\frac{\sqrt{\gamma R T_c}}{\gamma\,\left(\frac{2}{\gamma+1}\right)^{\frac{\gamma+1}{2(\gamma-1)}}}=${cs.toFixed(2)}\ \text{m/s}`,
    String.raw`\dot m=\frac{p_c A_t}{c^*}=\frac{${a.pc_pa.toFixed(0)}\times${at.toFixed(5)}}{${cs.toFixed(2)}}=${mdot.toFixed(3)}\ \text{kg/s}`,
    String.raw`\frac{A_e}{A_t}=\frac1{M}\left[\frac{2}{\gamma+1}\left(1+\frac{\gamma-1}{2}M^2\right)\right]^{\frac{\gamma+1}{2(\gamma-1)}}=${a.rapport_detente}\ \Rightarrow\ M_e=${me.toFixed(4)}`,
    String.raw`T_e=\frac{T_c}{1+\frac{\gamma-1}{2}M_e^2}=${te.toFixed(1)}\ \text{K},\quad v_e=M_e\sqrt{\gamma R T_e}=${ve.toFixed(1)}\ \text{m/s},\quad p_e=${(pe / 1e5).toFixed(3)}\ \text{bar}`,
    String.raw`F_{\text{vide}}=\lambda\,\dot m\,v_e+p_eA_e=${lam.toFixed(5)}\times${mdot.toFixed(2)}\times${ve.toFixed(1)}+${pe.toFixed(0)}\times${a.aire_sortie_m2.toFixed(5)}=${fVac.toFixed(0)}\ \text{N}`,
    String.raw`F_{\text{mer}}=F_{\text{vide}}-p_aA_e=${fVac.toFixed(0)}-101325\times${a.aire_sortie_m2.toFixed(5)}=${(fVac - 101_325 * a.aire_sortie_m2).toFixed(0)}\ \text{N}\ \ (\text{table : }${propTable.steady_state.thrust_sl_ss_n.toFixed(0)}\ \text{N})`,
  ];
  const rows: VerifRow[] = [
    rowMax('Débit ṁ = p_c·A_t/c* à la main contre le modèle, écart relatif', mdot / a.debit_col - 1, 1e-7, '(relatif)'),
    rowMax('Poussée du vide à la main contre la table, écart relatif', fVac / propTable.steady_state.thrust_vac_ss_n - 1, 1e-7, '(relatif)'),
    rowMax('Poussée au niveau de la mer à la main contre la table, écart relatif', (fVac - 101_325 * a.aire_sortie_m2) / propTable.steady_state.thrust_sl_ss_n - 1, 1e-7, '(relatif)'),
  ];
  return finish('mot-calcul-main', t0, rows, [], steps);
}

// ---------------------------------------------------------------------------------------- MESURES publiées (plausibilité)
function runMeasurements(): VerifResult {
  const t0 = performance.now();
  const { res } = simulate(1e-6, 1e-8);
  const N = res.t.length - 1;
  const tFrac = (a: Float64Array, f: number) => {
    const target = f * a[N]!;
    const i = a.findIndex((v) => v >= target);
    return i <= 0 ? res.t[0]! : res.t[i - 1]! + ((target - a[i - 1]!) / (a[i]! - a[i - 1]!)) * (res.t[i]! - res.t[i - 1]!);
  };
  const READ = 0.15; // incertitude de lecture des figures [s]
  const rows: VerifRow[] = [];
  rows.push({ label: 'Mesures publiées de démarrage (lues à l\'œil sur des figures de rapports NASA, ±0,15 s et ±5 %) contre le modèle', value: 'RL10A-3-3A (LOX/LH₂, cycle à détente, essai au sol) et SSME (LOX/LH₂, combustion étagée, essai E3001 jusqu\'à 80 % de la puissance)', reference: 'AUCUN de ces moteurs n\'est le moteur modélisé (LOX/CH₄, ~290 kN) ; aucune mesure de démarrage d\'un moteur LOX/CH₄ à pompes n\'est publique à notre connaissance : ceci contrôle la PLAUSIBILITÉ des durées et des formes, pas la justesse du modèle', verdict: 'info' });
  // 1. temps jusqu'à 80 % de la pression de chambre finale depuis l'ordre de démarrage
  const tm80 = tFrac(res.pcPa, 0.8);
  const t80 = [timeToFraction(RL10_PC, 0.8), timeToFraction(SSME_PC, 0.8)];
  const lo80 = Math.min(...t80) - READ;
  const hi80 = Math.max(...t80) + READ;
  const in80 = tm80 >= lo80 && tm80 <= hi80;
  rows.push({ label: 'Temps depuis l\'ordre de démarrage jusqu\'à 80 % de la pression de chambre finale', value: `modèle ${tm80.toFixed(2)} s ; RL10 ${t80[0]!.toFixed(2)} s ; SSME ${t80[1]!.toFixed(2)} s`, reference: 'les deux moteurs mesurés encadrent le modèle : la durée est plausible', tolerance: `dans [${lo80.toFixed(2)} ; ${hi80.toFixed(2)}] s (enveloppe des deux moteurs ± la lecture)`, margin: in80 ? 'dans l\'enveloppe' : 'hors enveloppe', verdict: in80 ? 'pass' : 'fail' });
  // 2. durée de la montée de 10 % à 80 % de la pression
  const dm = tm80 - tFrac(res.pcPa, 0.1);
  const dSsme = timeToFraction(SSME_PC, 0.8) - timeToFraction(SSME_PC, 0.1);
  const dRl = timeToFraction(RL10_PC, 0.8) - timeToFraction(RL10_PC, 0.1);
  const okRise = dm / dSsme >= 1 / 1.5 && dm / dSsme <= 1.5;
  rows.push({ label: 'Durée de la montée de 10 % à 80 % de la pression de chambre', value: `modèle ${dm.toFixed(2)} s ; SSME ${dSsme.toFixed(2)} s ; RL10 ${dRl.toFixed(2)} s`, reference: 'le SSME monte par paliers (amorçage de la chambre à 1,4 s, 25 % de puissance à 2,0 s, rampe de 2,4 s à 3,7 s) ; le RL10 monte presque en marche d\'escalier (amorçage du liquide à ~1,9 s) ; le modèle monte en courbe lisse dès t = 0', tolerance: 'facteur ≤ 1,5 par rapport au SSME', margin: `×${(dm / dSsme).toFixed(2)}`, verdict: okRise ? 'pass' : 'fail' });
  rows.push({ label: 'Forme de la montée : modèle contre RL10', value: `modèle ${dm.toFixed(2)} s contre ${dRl.toFixed(2)} s : ${(dm / dRl).toFixed(0)} fois plus lent`, reference: 'écart de FORME attendu : le modèle n\'a ni séquence d\'amorçage, ni palier, ni « marche » d\'amorçage du liquide ; il n\'est pas un défaut de calcul mais une limite de modélisation (0D sans prime)', verdict: 'info' });
  // 3. turbopompe : durée entre le premier mouvement (5 % de la vitesse finale) et 90 %
  const dPump = (rl: boolean) => (rl ? timeToFraction(RL10_PUMP, 0.9) - timeToFraction(RL10_PUMP, 0.05) : timeToFraction(SSME_PUMP, 0.9) - timeToFraction(SSME_PUMP, 0.05));
  const dwModel = tFrac(res.omegaTp, 0.9) - tFrac(res.omegaTp, 0.05);
  rows.push({ label: 'Turbopompe : durée entre 5 % et 90 % de la vitesse finale', value: `modèle ${dwModel.toFixed(2)} s ; RL10 (pompe à oxygène) ${dPump(true).toFixed(2)} s ; SSME (turbopompe HP carburant) ${dPump(false).toFixed(2)} s`, reference: `le modèle est ${(dwModel / dPump(false) * 100 - 100).toFixed(0)} % plus lent que le SSME et ${(dwModel / dPump(true) * 100 - 100).toFixed(0)} % plus lent que le RL10 : même ordre de grandeur (2-3 s), pas l'accord ; l'inertie de l'arbre (0,38 kg·m², sans source) est la constante qui commande ce temps (bac à sable)`, verdict: 'info' });
  rows.push({ label: 'Vitesse finale de l\'arbre', value: `modèle ${(res.omegaTp[N]! * 60 / (2 * Math.PI)).toFixed(0)} tr/min ; SSME 30 000 ; RL10 13 300`, reference: 'ordre de grandeur de moteurs de classes très différentes : aucune conclusion', verdict: 'info' });
  // 4. exactitude de référence d'un modèle de transitoire déjà calé
  rows.push({ label: 'Ce qu\'un modèle de transitoire CALÉ sur des données obtient (NASA CR-195478, fig. 8)', value: 'écart d\'environ 100 ms sur le temps de montée et dépassement de pression simulé ≈ 570 psia contre ≈ 490 mesurés (+18 %)', reference: 'le modèle du RL10 avait été construit composant par composant avec les données du constructeur ; le modèle ici n\'est calé sur aucun moteur : on ne peut pas attendre mieux que quelques centaines de ms, et le dépassement de pression du modèle (0 %) n\'est pas observé non plus sur le SSME', verdict: 'info' });
  // courbes normalisées
  const tt: number[] = [];
  const pcN: number[] = [];
  const wN: number[] = [];
  for (let i = 0; i <= N; i += 5) {
    tt.push(res.t[i]!);
    pcN.push(res.pcPa[i]! / res.pcPa[N]!);
    wN.push(res.omegaTp[i]! / res.omegaTp[N]!);
  }
  const norm = (s: { t: readonly number[]; v: readonly number[]; finalValue: number }) => ({ x: [...s.t], y: s.v.map((v) => v / s.finalValue) });
  const charts: VerifChart[] = [
    { title: 'Pression de chambre normalisée par sa valeur finale : modèle et deux moteurs mesurés', xLabel: 't depuis l\'ordre de démarrage [s]', yLabel: 'p_c / p_c final', series: [{ name: 'modèle (LOX/CH₄, 0D)', x: tt, y: pcN }, { name: 'RL10A-3-3A (mesure)', ...norm(RL10_PC), markers: true, dashed: true }, { name: 'SSME (mesure)', ...norm(SSME_PC), markers: true, dashed: true }], note: 'Mesures lues à l\'œil (±0,15 s, ±5 %) sur NASA CR-195478 fig. 8(a) et AIAA 97-2687 fig. 12.' },
    { title: 'Vitesse de turbopompe normalisée par sa valeur finale', xLabel: 't depuis l\'ordre de démarrage [s]', yLabel: 'vitesse / vitesse finale', series: [{ name: 'modèle', x: tt, y: wN }, { name: 'RL10 (pompe à oxygène)', ...norm(RL10_PUMP), markers: true, dashed: true }, { name: 'SSME (turbopompe HP carburant)', ...norm(SSME_PUMP), markers: true, dashed: true }] },
  ];
  return finish('mot-mesures', t0, rows, charts, [], `la montée de 10 % à 80 % de la pression de chambre est ×${(dm / dSsme).toFixed(2)} plus lente que celle du SSME mesuré (${dm.toFixed(2)} s contre ${dSsme.toFixed(2)} s) et ${(dm / dRl).toFixed(0)} fois plus lente que celle du RL10 : le modèle 0D lisse n'a ni séquence d'amorçage ni paliers ; limite de modélisation, constatée, non corrigée`);
}

export const MOTEUR_RUNNERS: Record<string, () => VerifResult> = {
  'mot-thermochimie': runThermo,
  'mot-tuyere-ideale': runIdealNozzle,
  'mot-regime-etabli': runSteady,
  'mot-integrateur': runIntegrator,
  'mot-decollement': runSeparation,
  'mot-mesures': runMeasurements,
  'mot-calcul-main': runHand,
};
