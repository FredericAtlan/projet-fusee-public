import {
  applyStudyNodeToState,
  createInitialStudyState,
  getVehicleEntry,
  persistStudyCase,
  reloadArtifactsIntoState,
  type WizardStepId,
} from './state.js';
import { tr } from '@projetfusee/specs';
import { renderStepVehicle } from './step_vehicle.js';
import { renderStepPhysics } from './step_physics.js';
import { renderStepRegulators } from './step_regulators.js';
import { mountStepSim } from './step_sim.js';
import { mountHeaderMusicPlayer } from '../../shared/music_player.js';
import { RO, RO_MODE_SUPPORTED, RO_STUDY, RO_SUPPORTED_VEHICLE, roAttach, roShowUnsupported } from './ro.js';

if (!RO) mountHeaderMusicPlayer();

const STEPS: readonly { id: WizardStepId; title: string }[] = [
  { id: '2a', title: tr('2a. Choix de la fusée', '2a. Rocket selection') },
  { id: '2b', title: tr('2b. Choix des physiques', '2b. Physics selection') },
  { id: '2c', title: tr('2c. Régulateurs & Batch', '2c. Regulators & Batch') },
  { id: '2d', title: tr('2d. Simulations 3D & Live', '2d. 3D & Live simulations') },
];

const el = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const st = createInitialStudyState();
let disposeSim: (() => void) | null = null;

function cleanupSim(): void {
  if (disposeSim) {
    disposeSim();
    disposeSim = null;
  }
}

function updateHeader(): void {
  const veh = getVehicleEntry(st);
  el('study-title-bar').textContent = st.label;
  el('study-meta-badge').textContent = `${veh.shortName} · ${st.studyId ?? tr('NON SAUVEGARDÉ', 'NOT SAVED')}`;
  el('storage-badge').textContent = st.storage === 'disk' ? tr('DISQUE data/artifacts/', 'DISK data/artifacts/') : 'LOCALSTORAGE';

  const traceLink = el<HTMLAnchorElement>('btn-study-trace');
  if (st.studyId) {
    traceLink.href = `../tracabilite/index.html?focus=${encodeURIComponent(st.studyId)}&lineageOnly=1`;
    traceLink.style.display = 'inline-block';
  } else {
    traceLink.style.display = 'none';
  }

  // Stepper
  const idxCur = STEPS.findIndex((s) => s.id === st.currentStep);
  el('wizard-stepper').innerHTML = STEPS.map(
    (s, idx) => `
      <button data-step="${s.id}" class="step-btn ${s.id === st.currentStep ? 'active' : idx < idxCur ? 'done' : ''}">
        ${s.title}
      </button>`,
  ).join('');

  el('wizard-stepper')
    .querySelectorAll<HTMLButtonElement>('button[data-step]')
    .forEach((btn) => {
      btn.addEventListener('click', () => {
        goToStep(btn.dataset.step as WizardStepId);
      });
    });

  const btnPrev = el<HTMLButtonElement>('btn-prev-step');
  const btnNext = el<HTMLButtonElement>('btn-next-step');
  btnPrev.disabled = idxCur <= 0;
  btnNext.disabled = idxCur >= STEPS.length - 1;
  btnNext.textContent = idxCur < STEPS.length - 1 ? tr(`Suivant : ${STEPS[idxCur + 1]!.title} →`, `Next: ${STEPS[idxCur + 1]!.title} →`) : tr('Étape finale (2d)', 'Final step (2d)');
}

function renderActiveStep(): void {
  cleanupSim();
  updateHeader();
  const body = el('wizard-body');
  if (st.currentStep === '2a') {
    renderStepVehicle(body, st, () => renderActiveStep());
  } else if (st.currentStep === '2b') {
    renderStepPhysics(body, st, () => renderActiveStep());
  } else if (st.currentStep === '2c') {
    disposeSim = renderStepRegulators(body, st, () => renderActiveStep(), () => goToStep('2d'));
  } else {
    disposeSim = mountStepSim(body, st, () => updateHeader());
  }
}

function goToStep(next: WizardStepId): void {
  st.currentStep = next;
  renderActiveStep();
}

el('btn-prev-step').addEventListener('click', () => {
  const idx = STEPS.findIndex((s) => s.id === st.currentStep);
  if (idx > 0) goToStep(STEPS[idx - 1]!.id);
});
el('btn-next-step').addEventListener('click', () => {
  const idx = STEPS.findIndex((s) => s.id === st.currentStep);
  if (idx < STEPS.length - 1) goToStep(STEPS[idx + 1]!.id);
});

el('btn-save-study').addEventListener('click', async () => {
  const saved = await persistStudyCase(st, false);
  updateHeader();
  const msg = el('wizard-toast');
  msg.innerHTML = tr(`Cas d'étude sauvegardé (${st.storage}) : <strong>${saved.id}</strong> · <a href="../tracabilite/index.html?focus=${encodeURIComponent(saved.id)}&lineageOnly=1">Traçabilité ↗</a>`, `Case study saved (${st.storage}): <strong>${saved.id}</strong> · <a href="../tracabilite/index.html?focus=${encodeURIComponent(saved.id)}&lineageOnly=1">Traceability ↗</a>`);
  msg.style.display = 'block';
  window.setTimeout(() => {
    msg.style.display = 'none';
  }, 5000);
});

el('btn-fork-study').addEventListener('click', async () => {
  if (!st.label.includes('(rév') && !st.label.includes('(rev')) st.label = `${st.label} ${tr('(rév.)', '(rev.)')}`;
  const saved = await persistStudyCase(st, true);
  updateHeader();
  const msg = el('wizard-toast');
  msg.innerHTML = tr(`Nouvelle révision créée (${st.storage}) : <strong>${saved.id}</strong> · <a href="../tracabilite/index.html?focus=${encodeURIComponent(saved.id)}&lineageOnly=1">Traçabilité ↗</a>`, `New revision created (${st.storage}): <strong>${saved.id}</strong> · <a href="../tracabilite/index.html?focus=${encodeURIComponent(saved.id)}&lineageOnly=1">Traceability ↗</a>`);
  msg.style.display = 'block';
  window.setTimeout(() => {
    msg.style.display = 'none';
  }, 5000);
});

async function boot(): Promise<void> {
  await reloadArtifactsIntoState(st);
  const qp = new URLSearchParams(window.location.search);
  const studyId = qp.get('study');
  const stepParam = qp.get('step') as WizardStepId | null;
  const paramSetId = qp.get('paramSet');

  if (RO) {
    // Lecture seule : valeurs par défaut de l'étude, étape 2d directement, aucune autre entrée (step / paramSet ignorés).
    const node = st.artifacts.find((a) => a.id === RO_STUDY && a.kind === 'study_case');
    const vehicleId = node?.study?.vehicleId ?? null;
    if (!node || vehicleId !== RO_SUPPORTED_VEHICLE) {
      roShowUnsupported(vehicleId, 'study');
      return;
    }
    if (!RO_MODE_SUPPORTED) {
      roShowUnsupported(vehicleId, 'mode');
      return;
    }
    applyStudyNodeToState(st, node);
    st.currentStep = '2d';
    renderActiveStep();
    roAttach();
    return;
  }

  if (studyId) {
    const found = st.artifacts.find((a) => a.id === studyId && a.kind === 'study_case');
    if (found) {
      applyStudyNodeToState(st, found);
    }
  }
  if (paramSetId) {
    const pNode = st.artifacts.find((a) => a.id === paramSetId && a.kind === 'param_set');
    if (pNode?.params) {
      if (pNode.vehicleId === 'veh-falcon9-b5' || pNode.vehicleId === 'veh-generique-n2') {
        st.vehicleId = pNode.vehicleId;
      }
      if (pNode.params.domain === 'ascent') {
        st.activeAscentParamId = pNode.id;
        st.ascentParams = { ...pNode.params };
      } else {
        st.activeLandingParamId = pNode.id;
        st.landingParams = { ...pNode.params };
      }
    }
  }
  if (stepParam && STEPS.some((s) => s.id === stepParam)) {
    st.currentStep = stepParam;
  } else {
    // Rejeu d'un cas d'étude ou nouveau cas : démarre en 2a pour traverser 2a -> 2b -> 2c -> 2d
    st.currentStep = '2a';
  }
  renderActiveStep();
}

void boot();
