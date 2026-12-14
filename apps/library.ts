import { tr, validateArtifactGraph, type ArtifactNode } from '@projetfusee/specs';
import { createStudyCaseArtifact } from '@projetfusee/analysis';
import {
  deleteArtifactById,
  downloadArtifactsJson,
  importArtifactsFromText,
  isSeedArtifact,
  loadArtifacts,
  resetArtifactsToSeed,
  saveArtifacts,
} from './shared/artifacts_client.js';
import {
  mountPadHero3D,
  type PadHeroController,
  type PadHeroVehicleId,
} from './shared/pad_hero_3d.js';
import { mountHeaderMusicPlayer } from './shared/music_player.js';

mountHeaderMusicPlayer();

function syncTopbarHeight(): void {
  if (document.body.classList.contains('in-shell')) {
    document.documentElement.style.setProperty('--topbar-h', '0px');
    return;
  }
  const hdr = document.querySelector<HTMLElement>('header.topbar');
  if (hdr) {
    document.documentElement.style.setProperty('--topbar-h', `${Math.ceil(hdr.getBoundingClientRect().height)}px`);
  }
}
syncTopbarHeight();
window.addEventListener('resize', syncTopbarHeight);

const el = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

const VEHICLE_META: Record<
  PadHeroVehicleId,
  { readonly name: string; readonly short: string; readonly specs: string }
> = {
  'veh-falcon9-b5': {
    name: 'Falcon 9 Block 5',
    short: tr('Falcon 9 Block 5 (549 t · 70 m · Retour 1er étage)', 'Falcon 9 Block 5 (549 t · 70 m · First-stage return)'),
    specs: tr('70 m · Ø 3,7 m · 549 t · 9× Merlin 1D (7 605 kN) · LC-39A', '70 m · Ø 3.7 m · 549 t · 9× Merlin 1D (7,605 kN) · LC-39A'),
  },
  'veh-generique-n2': {
    name: tr('Micro-lanceur générique N2', 'Generic N2 micro-launcher'),
    short: tr('Micro-lanceur générique N2 (18,5 t · 19 m)', 'Generic N2 micro-launcher (18.5 t · 19 m)'),
    specs: tr('19 m · Ø 1,6 m · 18,5 t · LOX/CH₄ (245,8 kN) · Tour 22 m', '19 m · Ø 1.6 m · 18.5 t · LOX/CH₄ (245.8 kN) · 22 m tower'),
  },
};

let allNodes: ArtifactNode[] = [];
let selectedStudyId: string | null = null;
let padHero: PadHeroController | null = null;
/** Téléphone : la liste est une feuille basse, repliée au départ pour laisser la scène 3D en vedette. */
const phoneLayout = (): boolean => window.matchMedia('(max-width: 700px)').matches;
let drawerCollapsed = phoneLayout();

/** Mémorise quels accordéons (studyId:section) sont ouverts pour ne pas les refermer au changement de sélection. */
const openAccordions = new Set<string>();

function resolveVehicleId(node: ArtifactNode): PadHeroVehicleId {
  const raw = node.study?.vehicleId ?? node.vehicleId;
  return raw === 'veh-generique-n2' ? 'veh-generique-n2' : 'veh-falcon9-b5';
}

function summarizePhysicsPills(node: ArtifactNode): string[] {
  const s = node.study;
  if (!s) return [];
  const f = s.physicsFlags;
  const r = s.returnPhysicsFlags;
  const pills: string[] = [];
  if (f.earthJ2) pills.push('J₂');
  if (f.earthRotation) pills.push('Coriolis');
  if (f.atmosphere) pills.push('US76');
  if (f.aeroModel === 'jorgensen') pills.push('Jorgensen 3D');
  if (f.transonicDragBump) pills.push(tr('Transsonique', 'Transonic'));
  if (f.jetDamping) pills.push('Jet Damp.');
  if (f.windAndDryden) pills.push(tr('Vent+Dryden', 'Wind+Dryden'));
  if (f.slosh3D) pills.push('Slosh AIAA');
  if (f.flexBending3D) pills.push(tr('Flex 2 modes', 'Flex 2 modes'));
  if (f.distributedAeroFlex) pills.push(tr('Aéro D1 (6st)', 'Aero D1 (6st)'));
  if (f.tailWagsDog) pills.push('TWD');
  if (f.emaActuator5thOrder) pills.push('EMA5 Strang');
  if (s.vehicleId === 'veh-falcon9-b5') {
    if (r.enableRetroScreening) pills.push(tr('Rétroprop.', 'Retropropulsion'));
    if (r.enableGridFinTransonicLoss) pills.push(tr('GridFins Trans.', 'GridFins Trans.'));
    if (r.enableMassEstimator) pills.push(tr('Est. Masse', 'Mass Est.'));
  }
  return pills;
}

function findRelatedParamSets(study: ArtifactNode): ArtifactNode[] {
  const vId = study.study?.vehicleId ?? study.vehicleId;
  return allNodes.filter((n) => n.kind === 'param_set' && n.vehicleId === vId);
}

function findRelatedRuns(study: ArtifactNode): ArtifactNode[] {
  const vId = study.study?.vehicleId ?? study.vehicleId;
  return allNodes.filter(
    (n) =>
      n.kind === 'sim_run' &&
      (n.parentIds.includes(study.id) || n.vehicleId === vId),
  );
}

function formatDayClock(hours: number): string {
  const hNorm = ((hours % 24) + 24) % 24;
  const hh = Math.floor(hNorm);
  const mm = Math.floor((hNorm - hh) * 60);
  const hhStr = String(hh).padStart(2, '0');
  const mmStr = String(mm).padStart(2, '0');
  let phase = tr('Nuit ★', 'Night ★');
  if (hNorm >= 5.4 && hNorm < 7.5) phase = tr('Aube', 'Dawn');
  else if (hNorm >= 7.5 && hNorm < 17.0) phase = tr('Jour', 'Day');
  else if (hNorm >= 17.0 && hNorm < 19.4) phase = tr('Coucher', 'Sunset');
  return `${hhStr}:${mmStr} · ${phase}`;
}

function syncDayCycleUi(hours: number, isAuto: boolean): void {
  const inHour = el<HTMLInputElement>('in-day-hour');
  const valClock = el('val-day-clock');
  const btnAuto = el<HTMLButtonElement>('btn-day-auto');
  if (document.activeElement !== inHour) {
    inHour.value = hours.toFixed(2);
  }
  valClock.textContent = formatDayClock(hours);
  btnAuto.textContent = isAuto ? tr('☀ Cycle : AUTO', '☀ Cycle: AUTO') : tr('☀ Cycle : MANUEL', '☀ Cycle: MANUAL');
  btnAuto.classList.toggle('primary', isAuto);
}

function updateHeroForStudy(study: ArtifactNode | undefined): void {
  const vId: PadHeroVehicleId = study ? resolveVehicleId(study) : 'veh-falcon9-b5';
  const meta = VEHICLE_META[vId];
  el('hud-veh-name').textContent = meta.name;
  el('hud-veh-specs').textContent = meta.specs;
  el('hud-study-name').textContent = study ? tr(`Cas sélectionné : ${study.label}`, `Selected case: ${study.label}`) : tr('Aucun cas sélectionné', 'No case selected');

  if (!padHero) {
    padHero = mountPadHero3D(el('pad-hero-3d'), vId, {
      initialTimeHours: 17.65,
      initialAutoCycle: true,
      onTimeChange: (h) => syncDayCycleUi(h, padHero?.isDayCycleAuto() ?? true),
    });
    syncDayCycleUi(17.65, true);
    const drawer = el('library-drawer');
    padHero.setLeftOverlayWidthPx(drawerCollapsed || phoneLayout() ? 0 : drawer.offsetWidth + 24);
  } else {
    padHero.setVehicle(vId);
  }
}

function render(): void {
  const check = validateArtifactGraph(allNodes);
  const dagBadge = el('dag-badge');
  dagBadge.className = `badge ${check.ok ? 'ok' : 'err'}`;
  dagBadge.textContent = check.ok
    ? tr(`DAG VALIDE (${check.nodeCount} nœuds · ${check.edgeCount} liens)`, `DAG VALID (${check.nodeCount} nodes · ${check.edgeCount} links)`)
    : tr(`DAG ERREUR (${check.issues.length})`, `DAG ERROR (${check.issues.length})`);
  if (window.self !== window.top) {
    window.parent.postMessage(
      {
        type: 'pf-badge',
        text: check.ok ? `DAG OK (${check.nodeCount}·${check.edgeCount})` : `DAG ERR (${check.issues.length})`,
        variant: check.ok ? 'ok' : 'err',
      },
      window.location.origin,
    );
  }

  const studies = allNodes.filter((n) => n.kind === 'study_case');
  const batches = allNodes.filter((n) => n.kind === 'batch_campaign');
  const params = allNodes.filter((n) => n.kind === 'param_set');
  const runs = allNodes.filter((n) => n.kind === 'sim_run');

  el('stat-studies').textContent = String(studies.length);
  el('stat-batches').textContent = String(batches.length);
  el('stat-params').textContent = String(params.length);
  el('stat-runs').textContent = String(runs.length);

  if (!selectedStudyId || !studies.some((s) => s.id === selectedStudyId)) {
    selectedStudyId = studies[0]?.id ?? null;
  }
  const activeStudy = studies.find((s) => s.id === selectedStudyId);
  updateHeroForStudy(activeStudy);

  const container = el('study-list');
  container.innerHTML = '';

  if (studies.length === 0) {
    container.innerHTML =
      tr('<div class="panel muted">Aucun cas d’étude enregistré. Cliquez sur <strong>+ Nouveau cas</strong> pour démarrer.</div>', '<div class="panel muted">No case study saved. Click <strong>+ New case</strong> to get started.</div>');
    return;
  }

  for (const st of studies) {
    const vId = resolveVehicleId(st);
    const meta = VEHICLE_META[vId];
    const pills = summarizePhysicsPills(st);
    const paramSets = findRelatedParamSets(st);
    const relRuns = findRelatedRuns(st);
    const isSelected = st.id === selectedStudyId;

    const kPhys = `${st.id}:phys`;
    const kParams = `${st.id}:params`;
    const kRuns = `${st.id}:runs`;

    const card = document.createElement('article');
    card.className = `study-card ${isSelected ? 'selected' : ''}`;
    card.dataset.studyId = st.id;
    card.innerHTML = `
      <div class="study-head">
        <div style="display:flex; gap:0.35rem; align-items:center; margin-bottom:0.26rem; flex-wrap:wrap;">
          ${isSelected ? `<span class="badge ok">${tr('EN VUE 3D', 'IN 3D VIEW')}</span>` : `<span class="badge">${st.status.toUpperCase()}</span>`}
          <span class="mono muted" style="font-size:0.68rem;">${st.id}</span>
          <a class="trace-mini" href="./tracabilite/index.html?focus=${encodeURIComponent(st.id)}&lineageOnly=1">${tr('Traçabilité ↗', 'Traceability ↗')}</a>
        </div>
        <h2>${st.label}</h2>
      </div>

      <div class="muted" style="font-size:0.77rem;">
        <strong>${tr('Fusée :', 'Rocket:')}</strong> ${meta.short}
        <a class="trace-mini" style="margin-left:0.28rem;" href="./tracabilite/index.html?focus=${encodeURIComponent(vId)}&lineageOnly=1">${tr('artefact fusée', 'rocket artifact')}</a>
      </div>

      <p class="muted" style="margin:0; font-size:0.76rem; line-height:1.35;">${st.study?.description ?? st.provenance.originNote}</p>

      <!-- Accordéon 1 : Physiques actives -->
      <details class="card-acc" data-acc="${kPhys}" ${openAccordions.has(kPhys) ? 'open' : ''}>
        <summary>
          <span><span class="chev">▶</span>${tr('Physiques actives', 'Active physics')}</span>
          <span class="badge ok">${pills.length}</span>
        </summary>
        <div class="acc-body">
          <div class="pill-wrap">
            ${pills.map((p) => `<span class="pill on">${p}</span>`).join('')}
          </div>
        </div>
      </details>

      <!-- Accordéon 2 : Réglages régulateur disponibles -->
      <details class="card-acc" data-acc="${kParams}" ${openAccordions.has(kParams) ? 'open' : ''}>
        <summary>
          <span><span class="chev">▶</span>${tr('Réglages régulateur disponibles', 'Available controller tunings')}</span>
          <span class="badge">${paramSets.length}</span>
        </summary>
        <div class="acc-body">
          <div class="param-list">
            ${
              paramSets.length === 0
                ? tr('<div class="muted" style="font-size:0.74rem;">Aucun réglage calibré — à paramétrer en 2c.</div>', '<div class="muted" style="font-size:0.74rem;">No calibrated tuning — to be set up in 2c.</div>')
                : paramSets
                    .slice(0, 6)
                    .map(
                      (p) => `
                  <div class="param-row">
                    <span>
                      <span class="badge" style="margin-right:0.3rem; font-size:0.62rem;">${p.params?.domain === 'landing' ? tr('RETOUR', 'RETURN') : tr('DÉCOLLAGE', 'LIFTOFF')}</span>
                      ${p.label}
                    </span>
                    <a class="trace-mini" href="./tracabilite/index.html?focus=${encodeURIComponent(p.id)}&lineageOnly=1">DAG ↗</a>
                  </div>`,
                    )
                    .join('')
            }
          </div>
        </div>
      </details>

      <!-- Accordéon 3 : Runs tracés -->
      <details class="card-acc" data-acc="${kRuns}" ${openAccordions.has(kRuns) ? 'open' : ''}>
        <summary>
          <span><span class="chev">▶</span>${tr('Runs tracés', 'Traced runs')}</span>
          <span class="badge">${relRuns.length}</span>
        </summary>
        <div class="acc-body">
          <div class="pill-wrap">
            ${
              relRuns.length === 0
                ? tr('<span class="muted" style="font-size:0.74rem;">Aucun run enregistré</span>', '<span class="muted" style="font-size:0.74rem;">No run recorded</span>')
                : relRuns
                    .slice(-6)
                    .map(
                      (r) =>
                        `<a class="trace-mini" href="./tracabilite/index.html?focus=${encodeURIComponent(r.id)}&lineageOnly=1" style="border-color:${r.status === 'pass' ? '#34d399' : '#f87171'}; color:${r.status === 'pass' ? '#34d399' : '#f87171'};">${r.label}</a>`,
                    )
                    .join('')
            }
          </div>
        </div>
      </details>

      <div class="card-actions">
        <a href="./etude/index.html?study=${encodeURIComponent(st.id)}"><button class="primary">${tr('Rejouer / Ouvrir (2a → 2d)', 'Replay / Open (2a → 2d)')}</button></a>
        <button data-fork="${st.id}">${tr('Dupliquer (Fork)', 'Duplicate (Fork)')}</button>
        <a href="./tracabilite/index.html?focus=${encodeURIComponent(st.id)}&lineageOnly=1"><button>${tr('Graphe DAG', 'DAG graph')}</button></a>
        ${!isSeedArtifact(st.id) ? `<button data-delete="${st.id}" style="border-color:rgba(248,113,113,0.45); color:#fca5a5;">${tr('Supprimer', 'Delete')}</button>` : ''}
      </div>
    `;

    // Mémoriser l'état des accordéons
    card.querySelectorAll<HTMLDetailsElement>('details.card-acc').forEach((det) => {
      det.addEventListener('click', (ev) => {
        ev.stopPropagation();
        if (selectedStudyId !== st.id) {
          selectedStudyId = st.id;
          // On sélectionne aussi le projet en 3D sans fermer l'accordéon cliqué
          const key = det.dataset.acc;
          if (key) {
            if (!det.open) openAccordions.add(key);
            else openAccordions.delete(key);
          }
          window.setTimeout(() => render(), 0);
        }
      });
      det.addEventListener('toggle', () => {
        const key = det.dataset.acc;
        if (!key) return;
        if (det.open) openAccordions.add(key);
        else openAccordions.delete(key);
      });
    });

    // Clic sur la carte -> sélectionne le cas et change le lanceur 3D en arrière-plan
    card.addEventListener('click', (ev) => {
      const target = ev.target as HTMLElement;
      if (target.closest('a') || target.closest('button') || target.closest('summary')) return;
      if (selectedStudyId !== st.id) {
        selectedStudyId = st.id;
        render();
      }
    });

    const forkBtn = card.querySelector<HTMLButtonElement>(`button[data-fork="${st.id}"]`);
    forkBtn?.addEventListener('click', async (ev) => {
      ev.stopPropagation();
      if (!st.study) return;
      const forked = createStudyCaseArtifact({
        label: `${st.label} ${tr('(variante)', '(variant)')}`,
        parentStudyId: st.id,
        study: {
          ...st.study,
          physicsFlags: { ...st.study.physicsFlags },
          returnPhysicsFlags: { ...st.study.returnPhysicsFlags },
        },
        createdBy: 'ui_live_edit',
        status: 'draft',
      });
      await saveArtifacts([forked]);
      window.location.href = `./etude/index.html?study=${encodeURIComponent(forked.id)}`;
    });

    const delBtn = card.querySelector<HTMLButtonElement>(`button[data-delete="${st.id}"]`);
    delBtn?.addEventListener('click', async (ev) => {
      ev.stopPropagation();
      if (!window.confirm(tr(`Supprimer le cas d'étude « ${st.label} » ?`, `Delete case study “${st.label}”?`))) return;
      await deleteArtifactById(st.id);
      if (selectedStudyId === st.id) selectedStudyId = null;
      await boot();
    });

    container.appendChild(card);
  }
}

el('btn-cam-reset').addEventListener('click', () => {
  padHero?.resetCamera();
});

el('btn-cam-autorot').addEventListener('click', () => {
  if (!padHero) return;
  const next = !padHero.isAutoRotate();
  padHero.setAutoRotate(next);
  const btn = el('btn-cam-autorot');
  btn.textContent = tr(`Rotation auto : ${next ? 'ON' : 'OFF'}`, `Auto-rotate: ${next ? 'ON' : 'OFF'}`);
  btn.classList.toggle('primary', next);
});

if (drawerCollapsed) {
  el('library-drawer').classList.add('collapsed');
  el('btn-toggle-drawer').textContent = tr('Afficher liste', 'Show list');
}

el('btn-toggle-drawer').addEventListener('click', () => {
  drawerCollapsed = !drawerCollapsed;
  const drawer = el('library-drawer');
  drawer.classList.toggle('collapsed', drawerCollapsed);
  el('btn-toggle-drawer').textContent = drawerCollapsed ? tr('Afficher liste', 'Show list') : tr('Masquer liste', 'Hide list');
  padHero?.setLeftOverlayWidthPx(drawerCollapsed || phoneLayout() ? 0 : drawer.offsetWidth + 24);
});

el('btn-day-auto').addEventListener('click', () => {
  if (!padHero) return;
  const next = !padHero.isDayCycleAuto();
  padHero.setDayCycleAuto(next);
  syncDayCycleUi(padHero.getTimeOfDay(), next);
});

el<HTMLInputElement>('in-day-hour').addEventListener('input', (ev) => {
  if (!padHero) return;
  const h = Number((ev.target as HTMLInputElement).value);
  padHero.setDayCycleAuto(false);
  padHero.setTimeOfDay(h);
  syncDayCycleUi(h, false);
});

async function boot(): Promise<void> {
  const loaded = await loadArtifacts();
  allNodes = loaded.artifacts;
  el('storage-badge').textContent = loaded.storage === 'disk' ? tr('DISQUE data/artifacts/', 'DISK data/artifacts/') : 'LOCALSTORAGE';
  render();
}

el('btn-export').addEventListener('click', () => downloadArtifactsJson(allNodes));
el('btn-reset-seed')?.addEventListener('click', async () => {
  if (!window.confirm(tr('Réinitialiser la bibliothèque aux cas de référence initiaux ? (Les cas personnalisés non exportés seront effacés.)', 'Reset the library to the initial reference cases? (Custom cases that have not been exported will be erased.)'))) return;
  await resetArtifactsToSeed();
  selectedStudyId = null;
  await boot();
});
el<HTMLInputElement>('in-import').addEventListener('change', async (ev) => {
  const file = (ev.target as HTMLInputElement).files?.[0];
  if (!file) return;
  await importArtifactsFromText(await file.text());
  await boot();
});

void boot();
