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
import { statusLabel } from './shared/artifacts_i18n.js';
import catalogueFr from '@catalogue/physiques.json';
import {
  mountPadHero3D,
  type PadHeroController,
  type PadHeroVehicleId,
} from './shared/pad_hero_3d.js';
import { mountHeaderMusicPlayer } from './shared/music_player.js';
import { enhanceRail, type RailController } from './shared/swipe_ui.js';

mountHeaderMusicPlayer();

// Nombre de physiques lu dans le catalogue (et non écrit à la main dans le HTML).
{
  const n = Array.isArray((catalogueFr as { phenomenes?: unknown[] }).phenomenes)
    ? (catalogueFr as { phenomenes: unknown[] }).phenomenes.length
    : 0;
  const btn = document.getElementById('btn-physics-catalogue');
  if (btn && n > 0) btn.textContent = tr(`Catalogue des ${n}\u00a0physiques`, `${n}-physics catalogue`);
}

/** Préférence système « réduire les animations » : la rotation automatique de la caméra démarre coupée. */
const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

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
let heroFailed = false;
/** Téléphone (≤ 860 px) : le panneau Configs est une feuille latérale gauche, fermée au départ pour laisser la scène 3D en vedette. */
const phoneMql = window.matchMedia('(max-width: 860px)');
const phoneLayout = (): boolean => phoneMql.matches;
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

let caseRail: RailController | null = null;
let paramRail: RailController | null = null;
function refreshRails(): void {
  caseRail ??= enhanceRail(el('study-list'));
  paramRail ??= enhanceRail(el('param-list'));
  caseRail.refresh();
  paramRail.refresh();
}

function escapeHtml(v: unknown): string {
  return String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] ?? c);
}

/** Cartes « Réglages enregistrés » (nœuds param_set), visibles sur téléphone seulement. */
function renderParamCards(params: ArtifactNode[]): void {
  const box = el('param-list');
  const prevLeft = box.scrollLeft;
  box.innerHTML = '';
  if (params.length === 0) {
    box.innerHTML = `<div class="panel muted rail-card">${tr('Aucun réglage enregistré — à paramétrer en 2c.', 'No saved tuning — to be set up in 2c.')}</div>`;
    return;
  }
  for (const p of params) {
    const metrics = Object.entries(p.metrics ?? {}).slice(0, 4);
    const card = document.createElement('article');
    card.className = 'study-card param-card rail-card';
    card.style.cursor = 'default';
    card.innerHTML = `
      <div style="display:flex; gap:0.35rem; align-items:center; flex-wrap:wrap;">
        <span class="badge">${p.params?.domain === 'landing' ? tr('RETOUR', 'RETURN') : tr('DÉCOLLAGE', 'LIFTOFF')}</span>
        <span class="mono muted" style="font-size:0.66rem;">${escapeHtml(p.vehicleId ?? '')}</span>
      </div>
      <h2>${escapeHtml(p.label)}</h2>
      <div class="param-metrics">
        ${metrics.length === 0
          ? `<span class="muted" style="font-size:0.74rem;">${tr('Pas de métriques', 'No metrics')}</span>`
          : metrics.map(([k, v]) => `<span class="pill">${escapeHtml(k)} ${escapeHtml(typeof v === 'number' ? String(Number(v.toPrecision(4))) : String(v))}</span>`).join('')}
      </div>
      <div class="card-actions">
        <a href="./tracabilite/index.html?focus=${encodeURIComponent(p.id)}&lineageOnly=1"><button class="primary">${tr('Ouvrir (DAG)', 'Open (DAG)')}</button></a>
      </div>`;
    box.appendChild(card);
  }
  box.scrollLeft = prevLeft;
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
  btnAuto.textContent = isAuto ? tr('☀ Cycle\u00a0: AUTO', '☀ Cycle: AUTO') : tr('☀ Cycle\u00a0: MANUEL', '☀ Cycle: MANUAL');
  btnAuto.classList.toggle('primary', isAuto);
}

function updateHeroForStudy(study: ArtifactNode | undefined): void {
  const vId: PadHeroVehicleId = study ? resolveVehicleId(study) : 'veh-falcon9-b5';
  const meta = VEHICLE_META[vId];
  el('hud-veh-name').textContent = meta.name;
  el('hud-veh-specs').textContent = meta.specs;
  el('hud-study-name').textContent = study ? tr(`Cas sélectionné\u00a0: ${study.label}`, `Selected case: ${study.label}`) : tr('Aucun cas sélectionné', 'No case selected');

  if (!padHero && !heroFailed) {
    try {
      padHero = mountPadHero3D(el('pad-hero-3d'), vId, {
        initialTimeHours: 17.65,
        initialAutoCycle: true,
        onTimeChange: (h) => syncDayCycleUi(h, padHero?.isDayCycleAuto() ?? true),
      });
    } catch (err) {
      // Sans WebGL (navigateur, pilote ou réglage), la bibliothèque doit rester utilisable : on affiche un message à la place.
      heroFailed = true;
      console.warn('[bibliotheque] scène 3D indisponible :', err);
      const box = el('pad-hero-3d');
      box.style.cursor = 'default';
      box.innerHTML = `<p class="muted" style="position:absolute; right:1rem; top:1rem; max-width:22rem; margin:0; font-size:0.8rem;">${tr('Vue 3D indisponible\u00a0: WebGL n’est pas activé dans ce navigateur. La bibliothèque reste utilisable.', '3D view unavailable: WebGL is not enabled in this browser. The library remains usable.')}</p>`;
      document.querySelectorAll<HTMLButtonElement>('#btn-cam-reset, #btn-cam-autorot, #btn-day-auto').forEach((b) => { b.disabled = true; });
      el<HTMLInputElement>('in-day-hour').disabled = true;
      return;
    }
    syncDayCycleUi(17.65, true);
    if (reducedMotion) {
      padHero.setAutoRotate(false);
      syncAutoRotateButton(false);
    }
    const drawer = el('library-drawer');
    padHero.setLeftOverlayWidthPx(drawerCollapsed || phoneLayout() ? 0 : drawer.offsetWidth + 24);
  } else if (padHero) {
    padHero.setVehicle(vId);
  }
}

function syncAutoRotateButton(on: boolean): void {
  const btn = el('btn-cam-autorot');
  btn.textContent = tr(`Rotation auto\u00a0: ${on ? 'ON' : 'OFF'}`, `Auto-rotate: ${on ? 'ON' : 'OFF'}`);
  btn.classList.toggle('primary', on);
  btn.setAttribute('aria-pressed', String(on));
}

function render(): void {
  const check = validateArtifactGraph(allNodes);
  const dagBadge = el('dag-badge');
  dagBadge.className = `badge ${check.ok ? 'ok' : 'err'}`;
  dagBadge.textContent = check.ok
    ? tr(`DAG VALIDE (${check.nodeCount} nœuds · ${check.edgeCount} liens)`, `DAG VALID (${check.nodeCount} nodes · ${check.edgeCount} links)`)
    : tr(`DAG ERREUR (${check.issues.length})`, `DAG ERROR (${check.issues.length})`);
  dagBadge.title = check.ok ? '' : check.issues.slice(0, 8).join('\n');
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

  renderParamCards(params);
  const container = el('study-list');
  const prevScroll = container.scrollLeft;
  container.innerHTML = '';
  const newCard = document.createElement('article');
  newCard.className = 'study-card new-case-card rail-card phone-only';
  newCard.innerHTML = `
    <h2>${tr('Nouveau cas (2a → 2d)', 'New case (2a → 2d)')}</h2>
    <p class="muted" style="margin:0; font-size:0.76rem; line-height:1.35;">${tr('Créer un cas d’étude : lanceur, physiques, régulateur, run.', 'Create a case study: launcher, physics, controller, run.')}</p>
    <div class="card-actions"><a href="./etude/index.html?new=1"><button class="primary">${tr('+ Nouveau cas', '+ New case')}</button></a></div>`;
  container.appendChild(newCard);

  if (studies.length === 0) {
    container.innerHTML =
      tr('<div class="panel muted">Aucun cas d’étude enregistré. Cliquez sur <strong>+ Nouveau cas</strong> pour démarrer.</div>', '<div class="panel muted">No case study saved. Click <strong>+ New case</strong> to get started.</div>');
    container.prepend(newCard);
    refreshRails();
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
    card.className = `study-card rail-card ${isSelected ? 'selected' : ''}`;
    card.dataset.studyId = st.id;
    card.innerHTML = `
      <div class="study-head">
        <div style="display:flex; gap:0.35rem; align-items:center; margin-bottom:0.26rem; flex-wrap:wrap;">
          ${isSelected ? `<span class="badge ok">${tr('EN VUE 3D', 'IN 3D VIEW')}</span>` : `<span class="badge">${escapeHtml(statusLabel(st.status))}</span>`}
          <span class="mono muted" style="font-size:0.68rem;">${escapeHtml(st.id)}</span>
          <a class="trace-mini" href="./tracabilite/index.html?focus=${encodeURIComponent(st.id)}&lineageOnly=1">${tr('Traçabilité ↗', 'Traceability ↗')}</a>
        </div>
        <h2>${escapeHtml(st.label)}</h2>
      </div>

      <div class="muted" style="font-size:0.77rem;">
        <strong>${tr('Fusée\u00a0:', 'Rocket:')}</strong> ${meta.short}
        <a class="trace-mini" style="margin-left:0.28rem;" href="./tracabilite/index.html?focus=${encodeURIComponent(vId)}&lineageOnly=1">${tr('artefact fusée', 'rocket artifact')}</a>
      </div>

      <p class="muted" style="margin:0; font-size:0.76rem; line-height:1.35;">${escapeHtml(st.study?.description ?? st.provenance?.originNote ?? '')}</p>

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
                      ${escapeHtml(p.label)}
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
                        `<a class="trace-mini" href="./tracabilite/index.html?focus=${encodeURIComponent(r.id)}&lineageOnly=1" style="border-color:${r.status === 'pass' ? '#34d399' : '#f87171'}; color:${r.status === 'pass' ? '#34d399' : '#f87171'};">${escapeHtml(r.label)}</a>`,
                    )
                    .join('')
            }
          </div>
        </div>
      </details>

      <div class="card-actions">
        <a href="./etude/index.html?study=${encodeURIComponent(st.id)}"><button class="primary">${tr('Rejouer / Ouvrir (2a → 2d)', 'Replay / Open (2a → 2d)')}</button></a>
        <button data-fork="${escapeHtml(st.id)}">${tr('Dupliquer (Fork)', 'Duplicate (Fork)')}</button>
        <a href="./tracabilite/index.html?focus=${encodeURIComponent(st.id)}&lineageOnly=1"><button>${tr('Graphe DAG', 'DAG graph')}</button></a>
        ${!isSeedArtifact(st.id) ? `<button data-delete="${escapeHtml(st.id)}" style="border-color:rgba(248,113,113,0.45); color:#fca5a5;">${tr('Supprimer', 'Delete')}</button>` : ''}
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
        // Téléphone : on referme le panneau pour montrer le lanceur du cas choisi.
        if (phoneLayout()) window.setTimeout(() => setDrawerCollapsed(true), 250);
      }
    });

    const forkBtn = card.querySelector<HTMLButtonElement>('button[data-fork]');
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

    const delBtn = card.querySelector<HTMLButtonElement>('button[data-delete]');
    delBtn?.addEventListener('click', async (ev) => {
      ev.stopPropagation();
      if (!window.confirm(tr(`Supprimer le cas d’étude «\u00a0${st.label}\u00a0»\u00a0?`, `Delete case study “${st.label}”?`))) return;
      await deleteArtifactById(st.id);
      if (selectedStudyId === st.id) selectedStudyId = null;
      await boot();
    });

    container.appendChild(card);
  }
  container.scrollLeft = prevScroll;
  refreshRails();
}

el('btn-cam-reset').addEventListener('click', () => {
  padHero?.resetCamera();
});

el('btn-cam-autorot').addEventListener('click', () => {
  if (!padHero) return;
  const next = !padHero.isAutoRotate();
  padHero.setAutoRotate(next);
  syncAutoRotateButton(next);
});

const HANDLE_KEY = 'fusee-configs-handle-used';
function handleUsed(): boolean {
  try { return localStorage.getItem(HANDLE_KEY) === '1'; } catch { return false; }
}
function markHandleUsed(): void {
  try { localStorage.setItem(HANDLE_KEY, '1'); } catch { /* ignore */ }
  el('configs-handle').classList.remove('hint');
}
if (handleUsed()) el('configs-handle').classList.remove('hint');

function setDrawerCollapsed(collapsed: boolean, opts: { focus?: boolean } = {}): void {
  drawerCollapsed = collapsed;
  const drawer = el('library-drawer');
  drawer.classList.toggle('collapsed', collapsed);
  const phone = phoneLayout();
  const btn = el('btn-toggle-drawer');
  btn.textContent = phone
    ? (collapsed ? tr('Configs', 'Configs') : tr('Fermer', 'Close'))
    : (collapsed ? tr('Afficher liste', 'Show list') : tr('Masquer liste', 'Hide list'));
  btn.setAttribute('aria-expanded', String(!collapsed));
  el('configs-handle').setAttribute('aria-expanded', String(!collapsed));
  document.body.classList.toggle('configs-open', phone && !collapsed);
  el('drawer-scrim').hidden = !(phone && !collapsed);
  if (phone) {
    drawer.toggleAttribute('inert', collapsed);
    drawer.setAttribute('aria-hidden', String(collapsed));
    if (!collapsed) { markHandleUsed(); if (opts.focus !== false) el('btn-drawer-close').focus({ preventScroll: true }); }
    else if (opts.focus) el('configs-handle').focus({ preventScroll: true });
  } else {
    drawer.removeAttribute('inert');
    drawer.removeAttribute('aria-hidden');
  }
  padHero?.setLeftOverlayWidthPx(collapsed || phone ? 0 : drawer.offsetWidth + 24);
}
setDrawerCollapsed(drawerCollapsed, { focus: false });
requestAnimationFrame(() => requestAnimationFrame(() => document.body.classList.add('ready')));
phoneMql.addEventListener('change', () => setDrawerCollapsed(phoneLayout(), { focus: false }));

el('btn-toggle-drawer').addEventListener('click', () => setDrawerCollapsed(!drawerCollapsed, { focus: true }));
el('btn-drawer-close').addEventListener('click', () => setDrawerCollapsed(true, { focus: true }));
el('drawer-scrim').addEventListener('click', () => setDrawerCollapsed(true, { focus: true }));
document.addEventListener('keydown', (ev) => {
  if (ev.key === 'Escape' && phoneLayout() && !drawerCollapsed) setDrawerCollapsed(true, { focus: true });
});
el('btn-drawer-menu').addEventListener('click', () => {
  const box = el('drawer-actions');
  const open = !box.classList.contains('open');
  box.classList.toggle('open', open);
  el('btn-drawer-menu').setAttribute('aria-expanded', String(open));
});

// Poignée gauche : tap/clavier = ouvrir ; glissement vers la droite = ouvrir
{
  const handle = el('configs-handle');
  let startX: number | null = null;
  let dragged = false;
  handle.addEventListener('pointerdown', (ev) => {
    startX = ev.clientX;
    dragged = false;
    handle.setPointerCapture(ev.pointerId);
  });
  handle.addEventListener('pointermove', (ev) => {
    if (startX === null || dragged) return;
    if (ev.clientX - startX > 18) {
      dragged = true;
      setDrawerCollapsed(false);
    }
  });
  const endDrag = (): void => { startX = null; };
  handle.addEventListener('pointerup', endDrag);
  handle.addEventListener('pointercancel', endDrag);
  handle.addEventListener('click', () => {
    if (dragged) { dragged = false; return; }
    setDrawerCollapsed(false);
  });
}

// Balayages : ouverture depuis la bande du bas (35 % inférieurs), fermeture vers la gauche sur le panneau ou le voile
{
  let sx = 0;
  let sy = 0;
  let mode: 'open' | 'close' | null = null;
  let done = false;
  document.addEventListener('touchstart', (ev) => {
    mode = null;
    done = false;
    if (!phoneLayout() || ev.touches.length !== 1) return;
    const t = ev.touches[0]!;
    const target = ev.target as HTMLElement;
    sx = t.clientX;
    sy = t.clientY;
    if (drawerCollapsed) {
      if (sy > window.innerHeight * 0.65) mode = 'open';
    } else if ((target.closest('#library-drawer') && !target.closest('.card-rail')) || target.closest('#drawer-scrim')) {
      mode = 'close';
    }
  }, { passive: true });
  document.addEventListener('touchmove', (ev) => {
    if (!mode || done) return;
    const t = ev.touches[0]!;
    const dx = t.clientX - sx;
    const dy = t.clientY - sy;
    if (Math.abs(dx) < 56 || Math.abs(dx) < Math.abs(dy) * 1.5) return;
    if (mode === 'open' && dx > 0) { done = true; setDrawerCollapsed(false); }
    else if (mode === 'close' && dx < 0) { done = true; setDrawerCollapsed(true, { focus: true }); }
  }, { passive: true });
}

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
  if (!window.confirm(tr('Réinitialiser la bibliothèque aux cas de référence initiaux\u00a0? (Les cas personnalisés non exportés seront effacés.)', 'Reset the library to the initial reference cases? (Custom cases that have not been exported will be erased.)'))) return;
  await resetArtifactsToSeed();
  selectedStudyId = null;
  await boot();
});
el<HTMLInputElement>('in-import').addEventListener('change', async (ev) => {
  const input = ev.target as HTMLInputElement;
  const file = input.files?.[0];
  if (!file) return;
  try {
    const res = await importArtifactsFromText(await file.text());
    await boot();
    window.alert(tr(`${res.count} artefact(s) importé(s).`, `${res.count} artifact(s) imported.`));
  } catch (err) {
    window.alert(tr(`Import impossible\u00a0: ${err instanceof Error ? err.message : String(err)}`, `Import failed: ${err instanceof Error ? err.message : String(err)}`));
  } finally {
    // Permet de réimporter le même fichier après correction.
    input.value = '';
  }
});

void boot();
