import { tr } from '@projetfusee/specs';
import { renderRocketSketchSvg } from '../../shared/rocket_sketch.js';
import {
  VEHICLE_CATALOG,
  getParamSetsForStudy,
  transposeStudyToVehicle,
  type StudyWorkbenchState,
  type VehicleArtifactId,
  type VehicleCatalogEntry,
} from './state.js';

function renderVehicleDetails(v: VehicleCatalogEntry, st: StudyWorkbenchState): string {
  const m = v.spec.mass;
  const g = v.spec.geometry;
  const nAsc = st.artifacts.filter((a) => a.kind === 'param_set' && a.vehicleId === v.id && a.params?.domain === 'ascent').length;
  const nLand = st.artifacts.filter((a) => a.kind === 'param_set' && a.vehicleId === v.id && a.params?.domain === 'landing').length;
  return `
    <p class="muted" style="margin:0 0 0.65rem 0; font-size:0.84rem;">${v.tagline}</p>
    <div class="kpi-row" style="margin-bottom:0.65rem;">
      <div class="kpi"><div class="label">${tr('Masse m₀', 'Mass m₀')}</div><div class="val">${(m.m0Kg / 1000).toFixed(1)} t</div></div>
      <div class="kpi"><div class="label">${tr('Masse sèche', 'Dry mass')}</div><div class="val">${(m.mDryKg / 1000).toFixed(1)} t</div></div>
      <div class="kpi"><div class="label">${tr('Hauteur × Ø', 'Height × Ø')}</div><div class="val">${g.lengthM}m × ${g.diameterM}m</div></div>
      <div class="kpi"><div class="label">${tr('Capacités', 'Capabilities')}</div><div class="val" style="font-size:0.82rem;">${v.supportsReturn ? tr('Asc. + Retour', 'Ascent + Return') : tr('Ascension', 'Ascent')}</div></div>
    </div>
    <div class="muted" style="font-size:0.77rem; margin-bottom:0.4rem;">
      <strong>${tr('Provenance :', 'Provenance:')}</strong> ${v.provenanceSummary}
    </div>
    <div class="muted" style="font-size:0.77rem;">
      <strong>${tr('Réglages déjà en bibliothèque :', 'Settings already in library:')}</strong> ${nAsc} ${tr('décollage', 'liftoff')} · ${nLand} ${tr('retour', 'return')}
    </div>
  `;
}

export function renderStepVehicle(
  root: HTMLElement,
  st: StudyWorkbenchState,
  onChange: () => void,
): void {
  const entries = Object.values(VEHICLE_CATALOG);
  const currentVeh = VEHICLE_CATALOG[st.vehicleId];
  const otherVehicles = entries.filter((v) => v.id !== st.vehicleId);

  const transposeNoticeHtml = st.transposedNotice
    ? `<div style="margin-top:0.65rem; padding:0.5rem 0.7rem; border-radius:6px; border:1px solid rgba(251,191,36,0.45); background:rgba(251,191,36,0.1); color:#fde68a; font-size:0.79rem;">
         ↪ ${st.transposedNotice}
       </div>`
    : '';

  const vehicleSectionHtml = st.isReplay
    ? `
      <!-- Mode Rejeu : affiche uniquement le véhicule du cas d'étude (verrouillé pour préserver la traçabilité DAG) -->
      <article class="panel" style="border:2px solid var(--accent); background:rgba(56,189,248,0.06);">
        <div style="display:grid; grid-template-columns: 185px 1fr; gap:1.1rem; align-items:center;">
          <div style="background:#080e1a; border:1px solid var(--border); border-radius:8px; padding:0.55rem;">
            ${renderRocketSketchSvg({ vehicleId: currentVeh.id, compact: true })}
          </div>
          <div>
            <div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:0.5rem; margin-bottom:0.45rem;">
              <h2 style="margin:0; font-size:1.15rem;">${currentVeh.shortName}</h2>
              <div style="display:flex; gap:0.4rem; align-items:center; flex-wrap:wrap;">
                <span class="badge ok">${tr('VÉHICULE DU CAS REJOUÉ', 'VEHICLE OF THE REPLAYED CASE')}</span>
                <a class="trace-mini" href="../tracabilite/index.html?focus=${encodeURIComponent(currentVeh.id)}&lineageOnly=1">${tr('Traçabilité fusée ↗', 'Rocket traceability ↗')}</a>
              </div>
            </div>
            ${renderVehicleDetails(currentVeh, st)}

            <div style="margin-top:0.85rem; padding-top:0.7rem; border-top:1px solid var(--border); display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:0.5rem;">
              <span class="muted" style="font-size:0.76rem;">
                ${tr('En rejeu, le lanceur est verrouillé pour préserver la cohérence du graphe DAG. Pour réutiliser ce cas sur un autre lanceur :', 'In replay, the launcher is locked to preserve the consistency of the DAG graph. To reuse this case on another vehicle:')}
              </span>
              <div style="display:flex; gap:0.45rem; flex-wrap:wrap;">
                ${otherVehicles
                  .map(
                    (ov) =>
                      `<button class="btn-transpose" data-target-veh="${ov.id}" style="font-size:0.76rem;">${tr(`Transposer vers ${ov.shortName} (fork tracé)`, `Transpose to ${ov.shortName} (traced fork)`)}</button>`,
                  )
                  .join('')}
              </div>
            </div>
          </div>
        </div>
      </article>
    `
    : `
      <!-- Mode Nouveau cas : sélection libre parmi tous les lanceurs disponibles -->
      <div class="grid-2">
        ${entries
          .map((v) => {
            const selected = v.id === st.vehicleId;
            return `
              <article class="panel veh-card ${selected ? 'selected' : ''}" data-veh="${v.id}" style="cursor:pointer; border-width:${selected ? '2px' : '1px'}; border-color:${selected ? 'var(--accent)' : 'var(--border)'}; background:${selected ? 'rgba(56,189,248,0.08)' : 'var(--surface)'};">
                <div style="display:grid; grid-template-columns: 120px 1fr; gap:0.85rem; align-items:center;">
                  <div style="background:#080e1a; border:1px solid var(--border); border-radius:8px; padding:0.35rem;">
                    ${renderRocketSketchSvg({ vehicleId: v.id, compact: true })}
                  </div>
                  <div>
                    <div style="display:flex; justify-content:space-between; align-items:center; gap:0.4rem; margin-bottom:0.4rem;">
                      <h2 style="margin:0; font-size:1.05rem;">${v.shortName}</h2>
                      <div style="display:flex; gap:0.35rem; align-items:center;">
                        <span class="badge ${selected ? 'ok' : ''}">${selected ? tr('SÉLECTIONNÉ', 'SELECTED') : tr('CHOISIR', 'SELECT')}</span>
                        <a class="trace-mini" href="../tracabilite/index.html?focus=${encodeURIComponent(v.id)}&lineageOnly=1" onclick="event.stopPropagation()">DAG ↗</a>
                      </div>
                    </div>
                    ${renderVehicleDetails(v, st)}
                  </div>
                </div>
              </article>
            `;
          })
          .join('')}
      </div>
    `;

  root.innerHTML = `
    <div class="panel" style="margin-bottom: 1rem;">
      <div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:0.5rem; margin-bottom:0.65rem;">
        <div>
          <h2 style="margin:0;">${tr(`2a. Identité du cas d'étude &amp; ${st.isReplay ? 'Lanceur associé' : 'Choix de la fusée'}`, `2a. Case study identity &amp; ${st.isReplay ? 'Associated launcher' : 'Rocket selection'}`)}</h2>
          <div class="muted" style="font-size:0.8rem;">
            ${
              st.isReplay && st.studyId
                ? tr(`Rejeu du cas tracé <code class="mono">${st.studyId}</code> — vérifiez l’identité puis parcourez 2b → 2c → 2d.`, `Replay of traced case <code class="mono">${st.studyId}</code> — check the identity then go through 2b → 2c → 2d.`)
                : tr('Nouveau cas d’étude — sélectionnez un véhicule et nommez votre étude.', 'New case study — select a vehicle and name your study.')
            }
          </div>
        </div>
        ${
          st.studyId
            ? `<a class="trace-mini" href="../tracabilite/index.html?focus=${encodeURIComponent(st.studyId)}&lineageOnly=1">${tr('Traçabilité de ce cas ↗', 'Traceability of this case ↗')}</a>`
            : ''
        }
      </div>

      <div class="grid-2">
        <div class="control-group">
          <label for="in-study-label"><span>${tr("Nom du cas d'étude", 'Case study name')}</span></label>
          <input id="in-study-label" type="text" value="${st.label.replace(/"/g, '&quot;')}" style="background:var(--surface-2); color:var(--text); border:1px solid var(--border); border-radius:6px; padding:0.5rem 0.65rem; font-size:0.88rem;" />
        </div>
        <div class="control-group">
          <label for="in-study-desc"><span>${tr('Description / objectif', 'Description / objective')}</span></label>
          <textarea id="in-study-desc" rows="2" style="background:var(--surface-2); color:var(--text); border:1px solid var(--border); border-radius:6px; padding:0.45rem 0.65rem; font-size:0.84rem; font-family:inherit; resize:vertical; line-height:1.35;">${st.description.replace(/</g, '&lt;')}</textarea>
        </div>
      </div>
      ${transposeNoticeHtml}
    </div>

    ${vehicleSectionHtml}
  `;

  root.querySelector<HTMLInputElement>('#in-study-label')?.addEventListener('input', (ev) => {
    st.label = (ev.target as HTMLInputElement).value;
  });
  root.querySelector<HTMLTextAreaElement>('#in-study-desc')?.addEventListener('input', (ev) => {
    st.description = (ev.target as HTMLTextAreaElement).value;
  });

  root.querySelectorAll<HTMLButtonElement>('.btn-transpose').forEach((btn) => {
    btn.addEventListener('click', () => {
      const targetId = btn.dataset.targetVeh as VehicleArtifactId;
      transposeStudyToVehicle(st, targetId);
      onChange();
    });
  });

  root.querySelectorAll<HTMLElement>('.veh-card').forEach((card) => {
    card.addEventListener('click', () => {
      const nextId = card.dataset.veh as VehicleArtifactId;
      if (nextId !== st.vehicleId) {
        st.vehicleId = nextId;
        const entry = VEHICLE_CATALOG[nextId];
        if (!st.isReplay && !st.transposedNotice) {
          st.label = tr(`Nouveau cas d’étude — ${entry.shortName}`, `New case study — ${entry.shortName}`);
        }
        const ascSets = getParamSetsForStudy(st, 'ascent');
        if (ascSets[0]?.params?.domain === 'ascent') {
          st.activeAscentParamId = ascSets[0].id;
          st.ascentParams = { ...ascSets[0].params };
        } else {
          st.activeAscentParamId = null;
          st.ascentParams = { ...entry.defaultAscentParams };
        }
        onChange();
      }
    });
  });
}
