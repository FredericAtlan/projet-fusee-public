/**
 * Scène « Actionneur » (mobile) : la vue « regroupement » du site ordinateur, en colonne unique.
 * Source desktop = Étude → Régulateurs → étape ② « Le regroupement (Mixeur) » (mountStep2MixerAnimator, branché sur le vrai
 * mixeur headless allocateActuatorGroups) + étape ① « Inventaire des actionneurs » (renderStep1ActuatorsHtml + mountStep1ViewSwitcher),
 * toutes deux importées de apps/shared/regulator_pedagogy.ts SANS modification : seule la mise en page change (scene_actuator.css).
 * Lecture seule : les curseurs et boutons du mixeur ne pilotent que la démonstration locale (aucun artefact, aucun localStorage).
 * Le modèle d'actionneur d'ordre 5 de l'ancienne démo reste en bloc secondaire repliable (sa_response.ts).
 */
import { parseVehicleSpec, tr } from '@projetfusee/specs';
import type { VehicleSpec } from '@projetfusee/specs';
import f9Raw from '@data/vehicles/falcon9.json';
import genRaw from '@data/vehicles/generique.json';
import { mountStep1ViewSwitcher, mountStep2MixerAnimator, renderStep1ActuatorsHtml } from '../../shared/regulator_pedagogy.js';
import type { MountScene, SceneHandle } from './scene_types.js';
import { mountActuatorResponse } from './sa_response.js';
import './scene_actuator.css';

type VehId = 'f9' | 'n2';
const VEHICLES: Record<VehId, { spec: VehicleSpec; isF9: boolean; short: () => string }> = {
  f9: { spec: parseVehicleSpec(f9Raw), isF9: true, short: () => 'Falcon 9 Block 5' },
  n2: { spec: parseVehicleSpec(genRaw), isF9: false, short: () => tr('Micro-lanceur générique N2', 'Generic micro-launcher N2') },
};

export const mountActuatorScene: MountScene = (host, ctx) => {
  void ctx; // pas de lien « mode ordinateur » dans cette scène
  const root = document.createElement('section');
  root.className = 'sa-root';
  root.setAttribute('aria-label', tr('Actionneurs et regroupement', 'Actuators and grouping'));
  root.innerHTML = `
    <div class="sa-head"><p class="sa-eyebrow">${tr('Pilotage', 'Control')}</p><h2>${tr('Le regroupement des actionneurs', 'Actuator grouping')}</h2></div>
    <div class="sa-seg" role="radiogroup" aria-label="${tr('Lanceur', 'Launcher')}">
      <button type="button" role="radio" data-veh="f9" aria-checked="true">Falcon 9</button>
      <button type="button" role="radio" data-veh="n2" aria-checked="false">${tr('Micro-lanceur N2', 'N2 micro-launcher')}</button>
    </div>
    <div class="sa-doc sa-mx" data-mixer></div>
    <details class="sa-sec" data-inv>
      <summary><span>${tr('① Inventaire des actionneurs', '① Actuator inventory')}</span><small>${tr('Avec quoi agit-on ?', 'What do we act with?')}</small></summary>
      <div class="sa-doc sa-inv" data-inv-body></div>
    </details>
    <details class="sa-sec" data-resp>
      <summary><span>${tr('Réponse de l’actionneur', 'Actuator response')}</span><small>${tr('Modèle d’ordre 5, retard et butée', '5th-order model, lag and stop')}</small></summary>
      <div class="sa-resp-host" data-resp-body></div>
    </details>`;
  host.appendChild(root);

  const q = <T extends Element>(s: string): T => root.querySelector(s) as T;
  const mixHost = q<HTMLElement>('[data-mixer]');
  const invDet = q<HTMLDetailsElement>('[data-inv]');
  const invBody = q<HTMLElement>('[data-inv-body]');
  const respDet = q<HTMLDetailsElement>('[data-resp]');
  const respBody = q<HTMLElement>('[data-resp-body]');
  const segBtns = Array.from(root.querySelectorAll<HTMLButtonElement>('[data-veh]'));

  let veh: VehId = 'f9';
  let active = false;
  let dispose: (() => void) | null = null;
  let resp: SceneHandle | null = null;
  // choix pédagogiques de l'utilisateur dans le mixeur (rejoués si le mixeur est remonté après une mise en veille)
  const picks: { scen?: string; demo?: string; view?: string } = { view: 'duo' };

  const mountMixer = (): void => {
    if (dispose) return;
    const v = VEHICLES[veh];
    dispose = mountStep2MixerAnimator(mixHost, { vehicle: v.spec, shortName: v.short(), isF9: v.isF9 });
    const click = (attr: string, val?: string): void => {
      if (val) mixHost.querySelector<HTMLButtonElement>(`button[${attr}="${val}"]`)?.click();
    };
    click('data-mx-scen', picks.scen);
    click('data-mx-demo', picks.demo);
    click('data-mx-view', picks.view);
  };
  const unmountMixer = (): void => { dispose?.(); dispose = null; };

  mixHost.addEventListener('click', (e) => {
    const b = (e.target as HTMLElement).closest<HTMLButtonElement>('button');
    if (!b) return;
    if (b.dataset.mxScen) picks.scen = b.dataset.mxScen;
    if (b.dataset.mxDemo) picks.demo = b.dataset.mxDemo;
    if (b.dataset.mxView) picks.view = b.dataset.mxView;
  });

  const renderInventory = (): void => {
    const v = VEHICLES[veh];
    invBody.innerHTML = renderStep1ActuatorsHtml({ vehicle: v.spec, shortName: v.short(), isF9: v.isF9, regTab: 'ascent' });
    mountStep1ViewSwitcher(invBody);
  };
  invDet.addEventListener('toggle', () => { if (invDet.open && !invBody.firstChild) renderInventory(); });

  const syncResp = (): void => {
    if (respDet.open && !resp) resp = mountActuatorResponse(respBody);
    resp?.setActive(active && respDet.open);
  };
  respDet.addEventListener('toggle', syncResp);

  segBtns.forEach((b) => b.addEventListener('click', () => {
    const next = b.dataset.veh as VehId;
    if (next === veh) return;
    veh = next;
    segBtns.forEach((x) => x.setAttribute('aria-checked', String(x === b)));
    const wasRunning = !!dispose;
    unmountMixer();
    if (wasRunning) mountMixer();
    if (invBody.firstChild) renderInventory();
  }));

  return {
    setActive(a: boolean): void {
      active = a;
      if (a) mountMixer(); else unmountMixer();
      syncResp();
    },
    destroy(): void {
      active = false;
      unmountMixer();
      resp?.destroy();
      resp = null;
      root.remove();
    },
  };
};
