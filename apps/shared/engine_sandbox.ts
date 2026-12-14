/**
 * Bac à sable « et si… » du démarrage du moteur 0D : curseurs sur les constantes du modèle, simulation TypeScript recalculée dans le navigateur.
 *
 * But : rendre visible que les durées du démarrage sont des CONSÉQUENCES d'hypothèses sans source (inertie de l'arbre, couple du démarreur,
 * séquence des vannes, pertes thermiques), pas des résultats. Ce n'est PAS un outil de prédiction : le modèle n'est confronté à aucun moteur réel.
 */
import { EngineThermoTable, LiquidEngine0DModel, defaultEngineParams, type EngineParams, type EngineTablesJson, type StartupResult } from '@projetfusee/kernel';
import type { VerifChart } from '@projetfusee/analysis';
import { tr } from '@projetfusee/specs';

interface Knob {
  readonly key: keyof EngineParams | 'pAmbKpa';
  readonly label: string;
  readonly unit: string;
  readonly min: number;
  readonly max: number;
  readonly step: number;
  readonly note: string;
}

const KNOBS: readonly Knob[] = [
  { key: 'tValveOxDur', label: tr('Durée d\'ouverture de la vanne d\'oxydant', 'Oxidizer valve opening time'), unit: 's', min: 0.1, max: 1.5, step: 0.05, note: tr('hypothèse du modèle (0,45 s) : aucune source', 'model assumption (0.45 s): no source') },
  { key: 'tValveFuelDur', label: tr('Durée d\'ouverture de la vanne de méthane', 'Methane valve opening time'), unit: 's', min: 0.1, max: 1.5, step: 0.05, note: tr('hypothèse (0,45 s)', 'assumption (0.45 s)') },
  { key: 'tValveFuelStart', label: tr('Instant d\'ouverture de la vanne de méthane', 'Methane valve opening instant'), unit: 's', min: 0, max: 0.8, step: 0.02, note: tr('hypothèse (0,12 s) ; l\'oxydant s\'ouvre à 0,05 s', 'assumption (0.12 s); the oxidizer opens at 0.05 s') },
  { key: 'tIgnStart', label: tr('Instant d\'allumage', 'Ignition instant'), unit: 's', min: 0, max: 0.8, step: 0.02, note: tr('hypothèse (0,18 s)', 'assumption (0.18 s)') },
  { key: 'iShaft', label: tr('Inertie de l\'arbre de turbopompe', 'Turbopump shaft inertia'), unit: 'kg·m²', min: 0.1, max: 1.5, step: 0.02, note: tr('hypothèse (0,38 kg·m²) : fixe l\'essentiel de la durée du démarrage', 'assumption (0.38 kg·m²): sets most of the startup duration') },
  { key: 'tauStarterPeak', label: tr('Couple de pointe du démarreur', 'Starter peak torque'), unit: 'N·m', min: 200, max: 1500, step: 25, note: tr('hypothèse (750 N·m)', 'assumption (750 N·m)') },
  { key: 'tStarterEnd', label: tr('Constante de temps du démarreur', 'Starter time constant'), unit: 's', min: 0.3, max: 2, step: 0.05, note: tr('hypothèse (0,9 s)', 'assumption (0.9 s)') },
  { key: 'qWallFrac', label: tr('Pertes thermiques à la paroi', 'Wall heat losses'), unit: '', min: 0, max: 0.15, step: 0.005, note: tr('hypothèse (3 %) : fixe le c* effectif (c* ∝ √(1 − q))', 'assumption (3%): sets the effective c* (c* ∝ √(1 − q))') },
  { key: 'pAmbKpa', label: tr('Pression ambiante', 'Ambient pressure'), unit: 'kPa', min: 0, max: 101.325, step: 1, note: tr('101,3 kPa = niveau de la mer ; 0 = vide ; fait apparaître ou disparaître le décollement', '101.3 kPa = sea level; 0 = vacuum; makes separation appear or disappear') },
];

interface Summary {
  t50: number;
  t90: number;
  t99: number;
  pcFinalBar: number;
  thrustFinalKn: number;
  overshootPct: number;
  mrFinal: number;
  maxSideLoadN: number;
  separatedUntil: number | null;
  ms: number;
}

function summarize(r: StartupResult, ms: number, nozzleLen: number): Summary {
  const N = r.t.length - 1;
  const pcF = r.pcPa[N]!;
  let t50 = NaN;
  let t90 = NaN;
  let t99 = NaN;
  let pcMax = 0;
  let maxSide = 0;
  let lastSep: number | null = null;
  for (let i = 0; i <= N; i += 1) {
    const p = r.pcPa[i]!;
    pcMax = Math.max(pcMax, p);
    if (Number.isNaN(t50) && p >= 0.5 * pcF) t50 = r.t[i]!;
    if (Number.isNaN(t90) && p >= 0.9 * pcF) t90 = r.t[i]!;
    if (Number.isNaN(t99) && p >= 0.99 * pcF) t99 = r.t[i]!;
    maxSide = Math.max(maxSide, Math.abs(r.sideLoadN[i]!));
    if (r.xSepM[i]! < nozzleLen - 1e-9) lastSep = r.t[i]!;
  }
  return { t50, t90, t99, pcFinalBar: pcF / 1e5, thrustFinalKn: r.thrustN[N]! / 1e3, overshootPct: (pcMax / pcF - 1) * 100, mrFinal: r.mr[N]!, maxSideLoadN: maxSide, separatedUntil: lastSep, ms };
}

export function mountEngineSandbox(container: HTMLElement, tables: EngineTablesJson, svgChart: (c: VerifChart) => string): void {
  const thermo = new EngineThermoTable(tables);
  const run = (over: Partial<Record<Knob['key'], number>>): { res: StartupResult; sum: Summary; params: EngineParams } => {
    const params = defaultEngineParams();
    let pAmb = 101_325;
    for (const [k, v] of Object.entries(over)) {
      if (k === 'pAmbKpa') pAmb = (v as number) * 1000;
      else (params as unknown as Record<string, number>)[k] = v as number;
    }
    const t0 = performance.now();
    const model = new LiquidEngine0DModel(thermo, params, pAmb);
    const res = model.simulateStartup([0, 8], 0.01, 1e-5, 1e-7);
    return { res, sum: summarize(res, performance.now() - t0, params.nozzle.length), params };
  };
  const defaults: Record<string, number> = {};
  const dp = defaultEngineParams();
  for (const k of KNOBS) defaults[k.key] = k.key === 'pAmbKpa' ? 101.325 : (dp as unknown as Record<string, number>)[k.key]!;
  const state: Record<string, number> = { ...defaults };

  container.innerHTML = `
    <p class="muted" style="font-size:0.82rem;margin:0 0 0.4rem;">${tr(`<strong>Ce n'est pas une prédiction.</strong> Le moteur n'est confronté à aucune mesure : les durées ci-dessous découlent de constantes sans source. Les curseurs montrent <em>de combien</em> elles en dépendent. Simulation TypeScript recalculée ici (≈ 0,5 s).`, `<strong>This is not a prediction.</strong> The engine is not compared against any measurement: the durations below follow from unsourced constants. The sliders show <em>how much</em> they depend on them. TypeScript simulation recomputed here (≈ 0.5 s).`)}</p>
    <div class="sandbox-grid" style="display:grid;grid-template-columns:repeat(auto-fit,minmax(260px,1fr));gap:0.4rem 1rem;">
      ${KNOBS.map(
        (k) => `<label style="font-size:0.8rem;display:block;">
          <span>${k.label} : <strong class="sb-val" data-k="${k.key}"></strong> ${k.unit}</span>
          <input type="range" class="sb-in" data-k="${k.key}" min="${k.min}" max="${k.max}" step="${k.step}" style="width:100%;">
          <span class="muted" style="font-size:0.72rem;">${k.note}</span>
        </label>`,
      ).join('')}
    </div>
    <div style="margin:0.5rem 0;"><button class="sb-reset" style="font-size:0.78rem;">${tr('Valeurs du modèle', 'Model values')}</button> <span class="sb-status muted" style="font-size:0.78rem;"></span></div>
    <div class="sb-out"></div>`;

  const baseline = run({});
  const valEls = container.querySelectorAll<HTMLElement>('.sb-val');
  const inEls = container.querySelectorAll<HTMLInputElement>('.sb-in');
  const out = container.querySelector<HTMLElement>('.sb-out')!;
  const status = container.querySelector<HTMLElement>('.sb-status')!;
  const fmt = (v: number, d = 2) => (Number.isFinite(v) ? v.toFixed(d) : '—');

  const refresh = (): void => {
    valEls.forEach((el) => {
      const k = el.dataset.k!;
      el.textContent = String(+state[k]!.toFixed(4));
    });
    inEls.forEach((el) => {
      el.value = String(state[el.dataset.k!]);
    });
  };

  const render = (): void => {
    status.textContent = tr('calcul…', 'computing…');
    setTimeout(() => {
      try {
        const over: Partial<Record<Knob['key'], number>> = {};
        for (const k of KNOBS) if (Math.abs(state[k.key]! - defaults[k.key]!) > 1e-12) over[k.key] = state[k.key]!;
        const cur = Object.keys(over).length ? run(over) : baseline;
        const b = baseline.sum;
        const s = cur.sum;
        const row = (label: string, bv: string, sv: string) => `<tr><td>${label}</td><td class="mono">${bv}</td><td class="mono">${sv}</td></tr>`;
        const sepTxt = (x: Summary) => (x.separatedUntil === null ? tr('jamais', 'never') : tr(`jusqu'à ${fmt(x.separatedUntil, 2)} s`, `until ${fmt(x.separatedUntil, 2)} s`));
        const tt = Array.from(cur.res.t).filter((_, i) => i % 5 === 0);
        const pick = (a: Float64Array, sc = 1) => Array.from(a).filter((_, i) => i % 5 === 0).map((v) => v * sc);
        const charts: VerifChart[] = [
          { title: tr('Pression de chambre', 'Chamber pressure'), xLabel: 't [s]', yLabel: 'p_c [bar]', series: [{ name: tr('modèle', 'model'), x: tt, y: pick(baseline.res.pcPa, 1e-5), dashed: true }, { name: tr('curseurs', 'sliders'), x: tt, y: pick(cur.res.pcPa, 1e-5) }] },
          { title: tr('Poussée à la pression ambiante choisie', 'Thrust at the chosen ambient pressure'), xLabel: 't [s]', yLabel: tr('poussée [kN]', 'thrust [kN]'), series: [{ name: tr('modèle', 'model'), x: tt, y: pick(baseline.res.thrustN, 1e-3), dashed: true }, { name: tr('curseurs', 'sliders'), x: tt, y: pick(cur.res.thrustN, 1e-3) }] },
          { title: tr('Position du décollement dans le divergent (1,05 m = pas de décollement)', 'Separation position in the nozzle bell (1.05 m = no separation)'), xLabel: 't [s]', yLabel: tr('x depuis le col [m]', 'x from the throat [m]'), series: [{ name: tr('modèle', 'model'), x: tt, y: pick(baseline.res.xSepM), dashed: true }, { name: tr('curseurs', 'sliders'), x: tt, y: pick(cur.res.xSepM) }] },
        ];
        out.innerHTML = `
          <table class="verif-table" style="margin:0.3rem 0;"><thead><tr><th>${tr('Grandeur', 'Quantity')}</th><th>${tr('Valeurs du modèle', 'Model values')}</th><th>${tr('Avec les curseurs', 'With the sliders')}</th></tr></thead><tbody>
            ${row(tr('50 % de la pression finale', '50% of final pressure'), `${fmt(b.t50)} s`, `${fmt(s.t50)} s`)}
            ${row(tr('90 % de la pression finale', '90% of final pressure'), `${fmt(b.t90)} s`, `${fmt(s.t90)} s`)}
            ${row(tr('99 % de la pression finale', '99% of final pressure'), `${fmt(b.t99)} s`, `${fmt(s.t99)} s`)}
            ${row(tr('Pression finale (8 s)', 'Final pressure (8 s)'), `${fmt(b.pcFinalBar)} bar`, `${fmt(s.pcFinalBar)} bar`)}
            ${row(tr('Poussée finale', 'Final thrust'), `${fmt(b.thrustFinalKn, 1)} kN`, `${fmt(s.thrustFinalKn, 1)} kN`)}
            ${row(tr('Dépassement de pression', 'Pressure overshoot'), `${fmt(b.overshootPct, 1)} %`, `${fmt(s.overshootPct, 1)} %`)}
            ${row(tr('Rapport de mélange final', 'Final mixture ratio'), fmt(b.mrFinal, 3), fmt(s.mrFinal, 3))}
            ${row(tr('Décollement de la tuyère', 'Nozzle flow separation'), sepTxt(b), sepTxt(s))}
            ${row(tr('Pic de charge latérale (empirique, non sourcée)', 'Peak side load (empirical, unsourced)'), `${fmt(b.maxSideLoadN, 0)} N`, `${fmt(s.maxSideLoadN, 0)} N`)}
          </tbody></table>
          <div class="sb-charts">${charts.map((c) => svgChart(c)).join('')}</div>`;
        status.textContent = tr(`simulation de 8 s en ${fmt(cur.sum.ms, 0)} ms`, `8 s simulation in ${fmt(cur.sum.ms, 0)} ms`);
      } catch (err) {
        out.innerHTML = `<p><span class="badge err">${tr('ÉCHEC', 'FAILED')}</span> ${tr("le solveur n'a pas convergé avec ces valeurs :", 'the solver did not converge with these values:')} <span class="mono">${String(err)}</span></p>`;
        status.textContent = '';
      }
    }, 10);
  };

  let timer: number | undefined;
  inEls.forEach((el) => {
    el.addEventListener('input', () => {
      state[el.dataset.k!] = Number(el.value);
      refresh();
      window.clearTimeout(timer);
      timer = window.setTimeout(render, 220);
    });
  });
  container.querySelector<HTMLButtonElement>('.sb-reset')!.addEventListener('click', () => {
    Object.assign(state, defaults);
    refresh();
    render();
  });
  refresh();
  render();
}
