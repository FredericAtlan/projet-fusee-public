/**
 * Étapes ④ (méthodes de réglage) et ⑥ (choix PID ou réseau de neurones) du parcours de régulation 2c.
 *
 * Aucun résultat n'est fabriqué : le comparatif de l'étape ⑥ rejoue, avec les mêmes fonctions headless que l'étape ⑤
 * (`evaluateSelectedAscentScenarios`, `evaluateSelectedLandingScenarios`), les MÊMES scénarios cochés une fois avec le régulateur
 * classique et une fois avec le réseau (amorcé, ou entraîné s'il l'a été). Les boutons réutilisent les identifiants déjà câblés
 * dans `renderStepRegulators` (`btn-arch-pid`, `btn-arch-mlp`, `c-land-law`, `btn-batch-nn-asc`, `btn-batch-nn-land`).
 */
import { tr } from '@projetfusee/specs';
import { resolveAscentMlpSpec } from '@projetfusee/gnc';
import {
  evaluateSelectedAscentScenarios,
  evaluateSelectedLandingScenarios,
  type LandingScenarioEval,
} from '@projetfusee/analysis';
import { getVehicleEntry, propF9Spec, propGenSpec, type StudyWorkbenchState } from './state.js';
import { ASCENT_MLP_ARCH, ASCENT_MLP_WEIGHTS, LANDING_MLP_ARCH, LANDING_MLP_WEIGHTS } from './mlp_arch.js';

type RegTab = 'ascent' | 'landing';
type AscSummary = ReturnType<typeof evaluateSelectedAscentScenarios>;

const PURPLE = '#c084fc';

function errorBlock(msg: string): string {
  return `<div class="card" style="padding:0.6rem; border-left:3px solid var(--err); font-size:0.78rem;">${tr('Comparatif indisponible :', 'Comparison unavailable:')} <code>${msg}</code></div>`;
}

/** Étape ④ — panneau court : quelles méthodes de réglage existent réellement dans l'outil. */
export function renderTuningMethodsHtml(regTab: RegTab): string {
  if (regTab === 'landing') {
    return `
      <div class="panel" style="margin-bottom:0.9rem; border-color:rgba(52,211,153,0.38);">
        <h3 style="margin:0 0 0.3rem 0;">${tr('Méthodes de réglage — Retour sur Terre', 'Tuning methods — Return to Earth')}</h3>
        <p class="muted" style="font-size:0.79rem; margin:0 0 0.65rem 0;">${tr('Trois lois classiques, un réseau de neurones, et des réglages communs ; tout se compare à l’étape ⑤ sur les mêmes scénarios cochés.', 'Three classic laws, one neural network, and shared settings; everything is compared in step ⑤ on the same checked scenarios.')}</p>
        <div style="display:grid; grid-template-columns:repeat(auto-fit, minmax(235px, 1fr)); gap:0.65rem; font-size:0.78rem;">
          <div class="card" style="padding:0.7rem; border-left:3px solid #34d399;">
            <strong>${tr('1. Choisir la loi de guidage', '1. Pick the guidance law')}</strong>
            <ul class="muted" style="margin:0.35rem 0 0 0; padding-left:1rem; line-height:1.45;">
              <li>${tr('<strong>Hoverslam 1D vertical</strong> : ne freine qu’en altitude.', '<strong>Vertical 1D hoverslam</strong>: brakes in altitude only.')}</li>
              <li>${tr('<strong>Forme fermée ZEM/ZEV + ressort</strong> : rappel latéral amorti (ω_lat).', '<strong>Closed form ZEM/ZEV + spring</strong>: damped lateral pull-back (ω_lat).')}</li>
              <li>${tr('<strong>Convexe, temps final libre t_f*</strong> : recalcule en direct la durée restante.', '<strong>Convex, free final time t_f*</strong>: recomputes the remaining duration live.')}</li>
              <li>${tr('<strong>Réseau de neurones (MLP)</strong> : voir l’étape ⑥.', '<strong>Neural network (MLP)</strong>: see step ⑥.')}</li>
            </ul>
          </div>
          <div class="card" style="padding:0.7rem; border-left:3px solid #38bdf8;">
            <strong>${tr('2. Régler à la main', '2. Tune by hand')}</strong>
            <p class="muted" style="margin:0.35rem 0 0 0; line-height:1.45;">${tr('Curseurs de l’inspecteur (étape ③) : couloir d’allumage, inclinaison max, avance latérale t_lead, pulsation ω_lat, porte verticale, estimateur de masse. Chaque changement relance aussitôt les scénarios cochés.', 'Inspector sliders (step ③): ignition corridor, max tilt, lateral lead t_lead, ω_lat, vertical gate, mass estimator. Every change immediately replays the checked scenarios.')}</p>
          </div>
          <div class="card" style="padding:0.7rem; border-left:3px solid #fbbf24;">
            <strong>${tr('3. Comparer en batch', '3. Compare in batch')}</strong>
            <p class="muted" style="margin:0.35rem 0 0 0; line-height:1.45;">${tr('« Calibrer batch » rejoue les lois sur les scénarios cochés et désigne la meilleure (posés, écart latéral, ergols).', '“Calibrate batch” replays the laws over the checked scenarios and names the best one (landed, lateral error, propellant).')}</p>
          </div>
        </div>
      </div>`;
  }
  return `
    <div class="panel" style="margin-bottom:0.9rem; border-color:rgba(56,189,248,0.38);">
      <h3 style="margin:0 0 0.3rem 0;">${tr('Méthodes de réglage — Décollage / Ascension', 'Tuning methods — Liftoff / Ascent')}</h3>
      <p class="muted" style="font-size:0.79rem; margin:0 0 0.65rem 0;">${tr('Trois façons de trouver K_p, K_d, K_i et le filtre Notch, et un critère commun : les marges de la boucle ouverte.', 'Three ways to find K_p, K_d, K_i and the notch filter, with one common criterion: the open-loop margins.')}</p>
      <div style="display:grid; grid-template-columns:repeat(auto-fit, minmax(235px, 1fr)); gap:0.65rem; font-size:0.78rem;">
        <div class="card" style="padding:0.7rem; border-left:3px solid #38bdf8;">
          <strong>${tr('1. Réglage manuel guidé par les marges', '1. Manual tuning guided by margins')}</strong>
          <p class="muted" style="margin:0.35rem 0 0 0; line-height:1.45;">${tr('Curseurs K_p, K_d, K_i, f₀ du Notch, retard. On lit en direct LFGM, HFGM, marge de phase, marge de retard, le gabarit de Nichols ±6 dB / ±30° et les pôles du modèle à 17 états (tous à gauche de l’axe imaginaire).', 'Sliders K_p, K_d, K_i, notch f₀, delay. You read live LFGM, HFGM, phase margin, delay margin, the ±6 dB / ±30° Nichols template and the poles of the 17-state model (all in the left half-plane).')}</p>
        </div>
        <div class="card" style="padding:0.7rem; border-left:3px solid #34d399;">
          <strong>${tr('2. Balayage K_p × K_d en batch', '2. K_p × K_d sweep in batch')}</strong>
          <p class="muted" style="margin:0.35rem 0 0 0; line-height:1.45;">${tr('« Calibrer batch PID » évalue une grille de couples (K_p, K_d) sur tous les scénarios cochés, retient le pire cas de chaque cellule (stabilité, marges, gabarit) et propose le meilleur couple ; une cellule se charge d’un clic.', '“Calibrate PID batch” evaluates a grid of (K_p, K_d) pairs over every checked scenario, keeps each cell’s worst case (stability, margins, template) and proposes the best pair; a cell loads with one click.')}</p>
        </div>
        <div class="card" style="padding:0.7rem; border-left:3px solid #fbbf24;">
          <strong>${tr('3. Cartographie de gains (4 points)', '3. Gain scheduling (4 points)')}</strong>
          <p class="muted" style="margin:0.35rem 0 0 0; line-height:1.45;">${tr('Gains par état physique du Stateflow (pas par le temps), avec adaptation à l’autorité μ_c(t) = T·l_g / I_yy. Option activable à l’étape ⑤.', 'Gains per physical Stateflow state (not by time), with adaptation to the authority μ_c(t) = T·l_g / I_yy. Can be enabled in step ⑤.')}</p>
        </div>
        <div class="card" style="padding:0.7rem; border-left:3px solid ${PURPLE};">
          <strong>${tr('4. Réseau de neurones : entraînement', '4. Neural network: training')}</strong>
          <p class="muted" style="margin:0.35rem 0 0 0; line-height:1.45;">${tr('Les poids ne se règlent pas à la main : le réseau part d’un amorçage calé sur le PID, puis une stratégie d’évolution les améliore sous une garde de vol 6-DOF. Voir l’étape ⑥.', 'Weights are not tuned by hand: the network starts from a seed matched to the PID, then an evolution strategy improves them under a 6-DOF flight guard. See step ⑥.')}</p>
        </div>
      </div>
    </div>`;
}

function cmpRow(label: string, a: string, b: string): string {
  return `<tr><td><strong>${label}</strong></td><td>${a}</td><td style="color:${PURPLE}; font-weight:700;">${b}</td></tr>`;
}

function statusBadge(ok: boolean, okTxt: string, koTxt: string): string {
  return `<span class="badge ${ok ? 'ok' : 'warn'}">${ok ? okTxt : koTxt}</span>`;
}

/** Dit sur quels scénarios le réseau a été entraîné : un score obtenu sur ses propres scénarios d'entraînement ne prouve pas qu'il généralise. */
function trainingSetNote(trainedScenarios: readonly string[] | undefined, ids: readonly string[]): string {
  const trainedSet = new Set(trainedScenarios ?? []);
  if (trainedSet.size === 0) {
    return `<p class="muted" style="margin:0.55rem 0 0 0; font-size:0.74rem; line-height:1.42;">${tr('Réseau amorcé, non entraîné : aucun scénario n’a servi à régler ses poids.', 'Seeded, untrained network: no scenario was used to tune its weights.')}</p>`;
  }
  const inTraining = ids.filter((id) => trainedSet.has(id)).length;
  const outside = ids.length - inTraining;
  return `<p class="muted" style="margin:0.55rem 0 0 0; font-size:0.74rem; line-height:1.42;">⚠️ ${tr(
    `${inTraining} des ${ids.length} scénarios comparés ont servi à entraîner le réseau (pas de jeu de test séparé) ; ${outside} n’en font pas partie. Sur ses propres scénarios d’entraînement, un score égal ou meilleur que la loi classique ne montre pas que le réseau généralise.`,
    `${inTraining} of the ${ids.length} compared scenarios were used to train the network (no separate test set); ${outside} were not. On its own training scenarios, a score equal to or better than the classic law does not show that the network generalises.`,
  )}</p>`;
}

function honestyNote(): string {
  return `
    <div class="card" style="padding:0.6rem 0.75rem; margin-top:0.7rem; border-left:3px solid #fbbf24; font-size:0.76rem; line-height:1.45;">
      <strong>${tr('Lecture honnête', 'Honest reading')}</strong> —
      ${tr('le réseau d’ascension amorcé reproduit le PID suivi du coupe-bande à environ 4 % près (3,9 %, fiche de vérification « régulateur réseau de neurones ») : il l’imite, il ne le bat pas. Les marges ci-dessus sont des marges linéaires ; la tenue en vol complet (6-DOF) n’est vérifiée que par la garde de vol de l’entraînement et les tests du dépôt, pas par ce tableau.', 'the seeded ascent network reproduces the PID followed by the notch to about 4% (3.9%, verification sheet “neural-network regulator”): it imitates it, it does not beat it. The margins above are linear margins; full 6-DOF flight behaviour is only checked by the training flight guard and the repository tests, not by this table.')}
    </div>`;
}

function ascentChoice(st: StudyWorkbenchState, vehicleName: string, summary: AscSummary | null): string {
  if (!summary) return errorBlock(tr('aucun résultat de scénario', 'no scenario result'));
  const veh = getVehicleEntry(st);
  const propTable = st.vehicleId === 'veh-falcon9-b5' ? propF9Spec : propGenSpec;
  const ids = summary.results.map((r) => r.scenarioId);
  const p = st.ascentParams;
  const isNeural = p.controlArchitecture === 'neural_mlp';

  const mlp = resolveAscentMlpSpec(p.neuralMlp, {
    kp: p.kp,
    kd: p.kd,
    ki: p.ki ?? 0.08,
    betaMaxDeg: p.betaMaxDeg,
    notchF0Hz: p.notchF0Hz,
    notchZetaNum: p.notchZetaNum,
    notchZetaDen: p.notchZetaDen,
    throttleMin: p.throttleMin,
    qBucketStartPa: p.qBucketStartPa,
    qLimitPa: p.qLimitPa,
  });
  // les réseaux amorcés portent aussi une graine : seule la liste des scénarios d'entraînement distingue un réseau entraîné
  const trained = (mlp.trainedScenarios?.length ?? 0) > 0;

  let pid: AscSummary;
  let nn: AscSummary;
  try {
    pid = evaluateSelectedAscentScenarios(veh.spec, propTable, st.physicsFlags, { ...p, controlArchitecture: p.gainScheduleEnabled ? 'pid_scheduled_notch' : 'pd_notch' }, ids);
    nn = evaluateSelectedAscentScenarios(veh.spec, propTable, st.physicsFlags, { ...p, controlArchitecture: 'neural_mlp', stateflowEnabled: true, neuralMlp: mlp }, ids);
  } catch (e) {
    return errorBlock(String(e instanceof Error ? e.message : e));
  }
  const maxOf = (s: AscSummary, k: 'maxBetaDeg' | 'maxThetaDeg') => Math.max(0, ...s.results.map((r) => r[k]));
  const mp = pid.spectrum.margins;
  const mn = nn.spectrum.margins;

  return `
    <div class="panel" style="margin-bottom:0.9rem; border-color:${isNeural ? 'rgba(192,132,252,0.5)' : 'rgba(56,189,248,0.4)'};">
      <div style="display:flex; justify-content:space-between; align-items:flex-start; flex-wrap:wrap; gap:0.5rem; margin-bottom:0.6rem;">
        <div>
          <h3 style="margin:0 0 0.2rem 0;">${tr(`⑥ Choisir le régulateur — ${vehicleName} (Décollage)`, `⑥ Choose the regulator — ${vehicleName} (Liftoff)`)}</h3>
          <p class="muted" style="margin:0; font-size:0.79rem; max-width:780px;">${tr(`PID classique (avec Notch et Stateflow) ou réseau de neurones end-to-end (MLP ${ASCENT_MLP_ARCH}, ${ASCENT_MLP_WEIGHTS} poids), évalués ci-dessous sur les mêmes scénarios cochés et avec les mêmes physiques 2b.`, `Classic PID (with notch and Stateflow) or end-to-end neural network (MLP ${ASCENT_MLP_ARCH}, ${ASCENT_MLP_WEIGHTS} weights), evaluated below on the same checked scenarios and the same 2b physics.`)}</p>
        </div>
        <span class="badge ${isNeural ? 'warn' : 'ok'}">${tr('Actif :', 'Active:')} ${isNeural ? '🧠 MLP' : '⚙️ PID'}</span>
      </div>

      <div style="display:flex; gap:0.45rem; flex-wrap:wrap; align-items:center; margin-bottom:0.7rem; padding:0.48rem 0.65rem; border-radius:8px; background:rgba(15,23,42,0.72); border:1px solid var(--border);">
        <span class="muted" style="font-size:0.75rem; font-weight:700;">${tr('Utiliser :', 'Use:')}</span>
        <button id="btn-arch-pid" class="${!isNeural ? 'primary' : ''}" style="font-size:0.77rem;">⚙️ ${tr('PID classique + Stateflow', 'Classic PID + Stateflow')}</button>
        <button id="btn-arch-mlp" class="${isNeural ? 'primary' : ''}" style="font-size:0.77rem; ${isNeural ? 'background:rgba(192,132,252,0.22); border-color:#c084fc; color:#f3e8ff;' : ''}">🧠 ${tr('Réseau de neurones (MLP)', 'Neural network (MLP)')}</button>
        ${statusBadge(trained, tr(`réseau entraîné · graine ${mlp.trainedSeed} · ${mlp.trainedScenarios?.length ?? 0} scénarios`, `trained network · seed ${mlp.trainedSeed} · ${mlp.trainedScenarios?.length ?? 0} scenarios`), tr('réseau amorcé, non entraîné', 'seeded network, not trained'))}
      </div>

      <table class="heatmap-table" style="font-size:0.76rem;">
        <thead><tr><th>${tr('Critère (mêmes scénarios)', 'Criterion (same scenarios)')}</th><th>⚙️ ${tr('PID classique', 'Classic PID')}</th><th>🧠 ${trained ? tr('Réseau entraîné', 'Trained network') : tr('Réseau amorcé', 'Seeded network')}</th></tr></thead>
        <tbody>
          ${cmpRow(tr('Scénarios conformes', 'Compliant scenarios'), `${pid.passCount} / ${pid.totalCount}`, `${nn.passCount} / ${nn.totalCount}`)}
          ${cmpRow(tr('Score minimax r', 'Minimax score r'), pid.worstMinMarginRatio.toFixed(2), nn.worstMinMarginRatio.toFixed(2))}
          ${cmpRow('LFGM / HFGM [dB]', `${mp.lfgmDb.toFixed(1)} / ${mp.hfgmDb.toFixed(1)}`, `${mn.lfgmDb.toFixed(1)} / ${mn.hfgmDb.toFixed(1)}`)}
          ${cmpRow(tr('Marge de phase / de retard', 'Phase / delay margin'), `${mp.phaseMarginDeg.toFixed(0)}° / ${mp.delayMarginMs.toFixed(0)} ms`, `${mn.phaseMarginDeg.toFixed(0)}° / ${mn.delayMarginMs.toFixed(0)} ms`)}
          ${cmpRow(tr('Stabilité (17 états)', 'Stability (17 states)'), mp.stable ? tr('stable', 'stable') : tr('INSTABLE', 'UNSTABLE'), mn.stable ? tr('stable', 'stable') : tr('INSTABLE', 'UNSTABLE'))}
          ${cmpRow(tr('Braquage max [°] / assiette max [°]', 'Max gimbal [°] / max attitude [°]'), `${maxOf(pid, 'maxBetaDeg').toFixed(1)} / ${maxOf(pid, 'maxThetaDeg').toFixed(1)}`, `${maxOf(nn, 'maxBetaDeg').toFixed(1)} / ${maxOf(nn, 'maxThetaDeg').toFixed(1)}`)}
          ${cmpRow(tr('Paramètres', 'Parameters'), `K_p=${p.kp.toFixed(2)} · K_d=${p.kd.toFixed(2)} · K_i=${(p.ki ?? 0.08).toFixed(2)}`, tr(`${mlp.weights.length} poids`, `${mlp.weights.length} weights`))}
        </tbody>
      </table>

      <div style="display:flex; gap:0.5rem; flex-wrap:wrap; align-items:center; margin-top:0.7rem;">
        <button id="btn-batch-nn-asc" style="border-color:#c084fc; background:rgba(192,132,252,0.18); color:#f3e8ff; font-weight:600;">${tr(`🧠 Entraîner batch MLP (${ids.length})`, `🧠 Train MLP batch (${ids.length})`)}</button>
        <span class="muted" style="font-size:0.73rem;">${tr('Stratégie d’évolution avec garde de vol 6-DOF (10 à 25 s) ; le résultat remplace le réseau ci-dessus et est tracé dans le DAG.', 'Evolution strategy with a 6-DOF flight guard (10 to 25 s); the result replaces the network above and is traced in the DAG.')}</span>
      </div>
      ${trainingSetNote(mlp.trainedScenarios, ids)}
      ${honestyNote()}
    </div>`;
}

function landingChoice(st: StudyWorkbenchState, vehicleName: string, evals: readonly LandingScenarioEval[]): string {
  const veh = getVehicleEntry(st);
  const retSpec = veh.spec.firstStageReturn;
  if (!retSpec || evals.length === 0) return errorBlock(tr('pas de scénario de retour à évaluer pour ce véhicule', 'no return scenario to evaluate for this vehicle'));
  const lp = st.landingParams;
  const ids = evals.map((e) => e.scenarioId);
  const isNeural = lp.guidanceLaw === 'neural-mlp';
  const classicLaw = isNeural ? 'convex-free-tf' : lp.guidanceLaw;
  const trained = (lp.neuralMlp?.trainedScenarios?.length ?? 0) > 0;
  const lawLabel: Record<string, string> = {
    'convex-free-tf': tr('Convexe t_f*', 'Convex t_f*'),
    'closed-form-spring': tr('Forme fermée ZEM/ZEV', 'Closed form ZEM/ZEV'),
    'hoverslam-1d-vertical': tr('Hoverslam 1D', '1D hoverslam'),
    'neural-mlp': 'MLP',
  };

  let classic: readonly LandingScenarioEval[];
  let nn: readonly LandingScenarioEval[];
  try {
    classic = evaluateSelectedLandingScenarios(retSpec, st.returnPhysicsFlags, { ...lp, guidanceLaw: classicLaw }, ids);
    nn = evaluateSelectedLandingScenarios(retSpec, st.returnPhysicsFlags, { ...lp, guidanceLaw: 'neural-mlp' }, ids);
  } catch (e) {
    return errorBlock(String(e instanceof Error ? e.message : e));
  }
  const agg = (r: readonly LandingScenarioEval[]) => ({
    pass: r.filter((x) => x.status === 'pass').length,
    x: Math.max(0, ...r.map((x) => Math.abs(x.xContactM))),
    v: Math.max(0, ...r.map((x) => Math.abs(x.vContactMS))),
    tilt: Math.max(0, ...r.map((x) => x.maxTiltDeg)),
    gim: Math.max(0, ...r.map((x) => x.maxGimbalDeg)),
    prop: r.reduce((a, x) => a + x.propellantUsedKg, 0) / Math.max(r.length, 1) / 1000,
  });
  const a = agg(classic);
  const b = agg(nn);
  const perScen = evals
    .map((e, i) => {
      const ok = (x: LandingScenarioEval | undefined) => (x ? `<span class="badge ${x.status === 'pass' ? 'ok' : 'err'}">${x.status === 'pass' ? tr('posé', 'landed') : tr('raté', 'failed')}</span>` : '–');
      return `<tr><td>${e.title}</td><td>${ok(classic[i])}</td><td>${ok(nn[i])}</td></tr>`;
    })
    .join('');

  return `
    <div class="panel" style="margin-bottom:0.9rem; border-color:${isNeural ? 'rgba(192,132,252,0.5)' : 'rgba(52,211,153,0.4)'};">
      <div style="display:flex; justify-content:space-between; align-items:flex-start; flex-wrap:wrap; gap:0.5rem; margin-bottom:0.6rem;">
        <div>
          <h3 style="margin:0 0 0.2rem 0;">${tr(`⑥ Choisir le régulateur — ${vehicleName} (Retour sur Terre)`, `⑥ Choose the regulator — ${vehicleName} (Return to Earth)`)}</h3>
          <p class="muted" style="margin:0; font-size:0.79rem; max-width:780px;">${tr(`Loi classique (${lawLabel[classicLaw]}) ou réseau de neurones (MLP ${LANDING_MLP_ARCH}, ${LANDING_MLP_WEIGHTS} poids), rejoués sur les mêmes scénarios cochés avec les mêmes physiques 2b.`, `Classic law (${lawLabel[classicLaw]}) or neural network (MLP ${LANDING_MLP_ARCH}, ${LANDING_MLP_WEIGHTS} weights), replayed on the same checked scenarios with the same 2b physics.`)}</p>
        </div>
        <span class="badge ${isNeural ? 'warn' : 'ok'}">${tr('Actif :', 'Active:')} ${isNeural ? '🧠 MLP' : `⚙️ ${lawLabel[lp.guidanceLaw]}`}</span>
      </div>

      <div style="display:flex; gap:0.45rem; flex-wrap:wrap; align-items:center; margin-bottom:0.7rem; padding:0.48rem 0.65rem; border-radius:8px; background:rgba(15,23,42,0.72); border:1px solid var(--border);">
        <label class="muted" for="c-land-law" style="font-size:0.75rem; font-weight:700;">${tr('Loi de guidage utilisée :', 'Guidance law in use:')}</label>
        <select id="c-land-law">
          <option value="convex-free-tf" ${lp.guidanceLaw === 'convex-free-tf' ? 'selected' : ''}>${tr('Convexe, temps final libre t_f*', 'Convex, free final time t_f*')}</option>
          <option value="closed-form-spring" ${lp.guidanceLaw === 'closed-form-spring' ? 'selected' : ''}>${tr('Forme fermée (ZEM/ZEV + ressort)', 'Closed form (ZEM/ZEV + spring)')}</option>
          <option value="hoverslam-1d-vertical" ${lp.guidanceLaw === 'hoverslam-1d-vertical' ? 'selected' : ''}>${tr('Hoverslam 1D vertical seul', 'Vertical-only 1D hoverslam')}</option>
          <option value="neural-mlp" ${lp.guidanceLaw === 'neural-mlp' ? 'selected' : ''}>🧠 ${tr('Réseau de neurones (MLP)', 'Neural network (MLP)')}</option>
        </select>
        ${statusBadge(trained, tr(`réseau entraîné · graine ${lp.neuralMlp?.trainedSeed}`, `trained network · seed ${lp.neuralMlp?.trainedSeed}`), tr('réseau amorcé, non entraîné', 'seeded network, not trained'))}
      </div>

      <table class="heatmap-table" style="font-size:0.76rem;">
        <thead><tr><th>${tr('Critère (mêmes scénarios)', 'Criterion (same scenarios)')}</th><th>⚙️ ${lawLabel[classicLaw]}</th><th>🧠 ${trained ? tr('Réseau entraîné', 'Trained network') : tr('Réseau amorcé', 'Seeded network')}</th></tr></thead>
        <tbody>
          ${cmpRow(tr('Posés sur la barge', 'Landed on the drone ship'), `${a.pass} / ${evals.length}`, `${b.pass} / ${evals.length}`)}
          ${cmpRow(tr('Pire écart latéral au contact [m]', 'Worst lateral miss at contact [m]'), a.x.toFixed(1), b.x.toFixed(1))}
          ${cmpRow(tr('Pire vitesse de contact [m/s]', 'Worst contact speed [m/s]'), a.v.toFixed(1), b.v.toFixed(1))}
          ${cmpRow(tr('Inclinaison max [°] / braquage max [°]', 'Max tilt [°] / max gimbal [°]'), `${a.tilt.toFixed(1)} / ${a.gim.toFixed(1)}`, `${b.tilt.toFixed(1)} / ${b.gim.toFixed(1)}`)}
          ${cmpRow(tr('Ergols moyens [t]', 'Mean propellant [t]'), a.prop.toFixed(2), b.prop.toFixed(2))}
        </tbody>
      </table>
      <table class="heatmap-table" style="font-size:0.74rem; margin-top:0.6rem;">
        <thead><tr><th>${tr('Scénario', 'Scenario')}</th><th>⚙️ ${lawLabel[classicLaw]}</th><th>🧠 MLP</th></tr></thead>
        <tbody>${perScen}</tbody>
      </table>

      <div style="display:flex; gap:0.5rem; flex-wrap:wrap; align-items:center; margin-top:0.7rem;">
        <button id="btn-batch-nn-land" style="border-color:#c084fc; background:rgba(192,132,252,0.18); color:#f3e8ff; font-weight:600;">${tr(`🧠 Entraîner batch MLP Barge (${ids.length})`, `🧠 Train drone-ship MLP batch (${ids.length})`)}</button>
        <span class="muted" style="font-size:0.73rem;">${tr('Stratégie d’évolution 30 générations × 8 avec garde de validation (13 à 17 s) ; le résultat remplace le réseau ci-dessus.', 'Evolution strategy, 30 generations × 8 with a validation guard (13 to 17 s); the result replaces the network above.')}</span>
      </div>
      ${trainingSetNote(lp.neuralMlp?.trainedScenarios, ids)}
      <div class="card" style="padding:0.6rem 0.75rem; margin-top:0.7rem; border-left:3px solid #fbbf24; font-size:0.76rem; line-height:1.45;">
        <strong>${tr('Lecture honnête', 'Honest reading')}</strong> —
        ${tr('plusieurs entrées du réseau d’atterrissage (temps restant, poussée verticale requise, fraction de corridor) sont calculées par la loi classique hoverslam/ZEM-ZEV : la poussée et l’allumage passent par le réseau mais restent ceux de cette loi. Selon le code du dépôt, le réseau amorcé seul est nettement moins bon que la loi convexe ; seul l’entraînement peut le rapprocher, et le tableau ci-dessus montre ce que donne l’état courant, sans plus.', 'several inputs of the landing network (time to go, required vertical thrust, corridor fraction) are computed by the classic hoverslam/ZEM-ZEV law: thrust and ignition pass through the network but remain that law’s. According to the repository code, the seeded network alone is markedly worse than the convex law; only training can bring it closer, and the table above shows what the current state gives, nothing more.')}
      </div>
    </div>`;
}

/** Étape ⑥ — PID classique ou réseau de neurones : état du réseau, comparatif factuel, actions déjà câblées. */
export function renderStep6ChoiceHtml(
  st: StudyWorkbenchState,
  vehicleName: string,
  regTab: RegTab,
  ascSummary: AscSummary | null,
  landEvals: readonly LandingScenarioEval[],
): string {
  return regTab === 'landing' ? landingChoice(st, vehicleName, landEvals) : ascentChoice(st, vehicleName, ascSummary);
}
