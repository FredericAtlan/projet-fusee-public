import katex from 'katex';
import 'katex/dist/katex.min.css';
import {
  auditInterfaceGraph,
  tr,
  type PhysicsFlags,
  type ReturnPhysicsFlags,
} from '@projetfusee/specs';
import {
  KERNEL_N1_EXTERNAL_INPUTS,
  KERNEL_N1_EXTERNAL_OUTPUTS,
  KERNEL_N1_SUBSYSTEM_MANIFESTS,
  KERNEL_N2_EXTERNAL_INPUTS,
  KERNEL_N2_EXTERNAL_OUTPUTS,
  KERNEL_N2_SUBSYSTEM_MANIFESTS,
} from '@projetfusee/kernel';
import {
  DEFAULT_RETURN_PHYSICS_FLAGS,
  PRESET_PHYSICS_N1,
  PRESET_PHYSICS_N2,
  PRESET_PHYSICS_N3,
} from '@projetfusee/analysis';
import catalogueFr from '@catalogue/physiques.json';
import { localizedDoc, type GlobModules } from './catalogue_i18n.js';
import { renderRocketSketchSvg, type SketchVehicleId } from './rocket_sketch.js';
import { hasVerification, mountVerification } from './verification_panel.js';

export interface CataloguePhenomenon {
  readonly id: string;
  readonly titre: string;
  readonly categorie: string;
  readonly niveau: string;
  readonly en_bref: string;
  readonly explication: string;
  readonly pieces: string[];
  readonly exterieurs: string[];
  readonly equations: { latex: string; lecture: string }[];
  readonly implementations: {
    auteur: string;
    version: string;
    fichier: string;
    symbole: string;
    ligne: number;
    statut: string;
    note?: string;
  }[];
  readonly verifications: string[];
  readonly limites: string[];
}

export interface PhysicsToggleBinding {
  readonly kind: 'physics' | 'return' | 'notch';
  readonly key: keyof PhysicsFlags | keyof ReturnPhysicsFlags | 'useNotch';
  readonly shortLabel: string;
}

/** Liaison explicite entre chaque phénomène du catalogue et les drapeaux réels du noyau (zéro case cosmétique). */
const PHENOMENON_BINDINGS: Record<string, readonly PhysicsToggleBinding[]> = {
  terre: [
    { kind: 'physics', key: 'earthJ2', shortLabel: tr('Gravité J₂', 'J₂ gravity') },
    { kind: 'physics', key: 'earthRotation', shortLabel: 'Coriolis Ω_E' },
  ],
  atmosphere: [{ kind: 'physics', key: 'atmosphere', shortLabel: 'US 1976' }],
  'aero-basculement': [{ kind: 'physics', key: 'transonicDragBump', shortLabel: tr('Bosse transsonique', 'Transonic drag bump') }],
  'migration-cg-cp-transsonique': [{ kind: 'physics', key: 'cgCpMigration', shortLabel: tr('Migration CG/CP (M)', 'CG/CP migration (M)') }],
  'jet-stream-3d': [{ kind: 'physics', key: 'windAndDryden', shortLabel: tr('Jet-Stream 3D & Vent', '3D jet stream & wind') }],
  'jet-damping': [{ kind: 'physics', key: 'jetDamping', shortLabel: tr('Amortissement de jet', 'Jet damping') }],
  vent: [{ kind: 'physics', key: 'windAndDryden', shortLabel: tr('Vent & Dryden', 'Wind & Dryden') }],
  'pas-de-tir': [{ kind: 'physics', key: 'padHoldDown', shortLabel: tr('4 pinces & twang', '4 hold-down clamps & twang') }],
  ballottement: [{ kind: 'physics', key: 'slosh3D', shortLabel: 'Slosh AIAA/Miles' }],
  flexion: [
    { kind: 'physics', key: 'flexBending3D', shortLabel: 'Modes η₁, η₂' },
    { kind: 'physics', key: 'distributedAeroFlex', shortLabel: tr('Aéro D1 (6 tronçons)', 'Aero D1 (6 sections)') },
  ],
  'tail-wags-dog': [{ kind: 'physics', key: 'tailWagsDog', shortLabel: tr('Inertie TWD', 'TWD inertia') }],
  actionneur: [{ kind: 'physics', key: 'emaActuator5thOrder', shortLabel: tr('EMA ordre 5', '5th-order EMA') }],
  capteur: [{ kind: 'physics', key: 'imuModalSlope', shortLabel: tr('Pentes IMU ψ', 'IMU ψ slopes') }],
  notch: [{ kind: 'notch', key: 'useNotch', shortLabel: tr('Filtre Notch', 'Notch filter') }],
  'retour-retropropulsion': [{ kind: 'return', key: 'enableRetroScreening', shortLabel: tr('Écrantage C_D ×0,35', 'C_D screening ×0.35') }],
  'grid-fins-transsonique': [{ kind: 'return', key: 'enableGridFinTransonicLoss', shortLabel: tr('Perte transsonique M≈1', 'Transonic loss M≈1') }],
  'guidage-hoverslam-convexe': [{ kind: 'return', key: 'enableMassEstimator', shortLabel: tr('Estimateur masse', 'Mass estimator') }],
};

const RETURN_ONLY_PHENOMENA = new Set<string>([
  'retour-retropropulsion',
  'grid-fins-transsonique',
  'guidage-hoverslam-convexe',
]);

export interface PhysicsExplorerConfigureModel {
  readonly physicsFlags: PhysicsFlags;
  readonly returnPhysicsFlags: ReturnPhysicsFlags;
  readonly useNotch: boolean;
  readonly onUpdate: (next: {
    physicsFlags: PhysicsFlags;
    returnPhysicsFlags: ReturnPhysicsFlags;
    useNotch: boolean;
  }) => void;
}

export interface PhysicsExplorerOptions {
  readonly mode: 'browse' | 'configure';
  readonly vehicleId: SketchVehicleId;
  readonly allowVehicleSwitch?: boolean;
  readonly onVehicleChange?: (nextVehicleId: SketchVehicleId) => void;
  readonly configure?: PhysicsExplorerConfigureModel;
  readonly initialPhenomenonId?: string;
  readonly initialActivePart?: string | null;
  readonly openCategories?: Set<string>;
  readonly onSelectionChange?: (sel: { selectedId: string; activePart: string | null }) => void;
  readonly onAuditSummary?: (summary: { ok: boolean; subsystemsCount: number; signalsCount: number; issuesCount: number }) => void;
}

// Traduction EN superposée (catalogue/en/physiques.json) : absente = repli silencieux sur le français
const catalogueEn = import.meta.glob('../../catalogue/en/physiques.json', { eager: true }) as GlobModules;
const catalogue = localizedDoc(catalogueFr, catalogueEn, 'physiques.json');
const phenomenes = catalogue.phenomenes as CataloguePhenomenon[];
const categories = catalogue.categories as Record<string, string>;
const statutTexts = (catalogue.statuts ?? {}) as Record<string, string>;
const partTexts = { ...(catalogue.pieces ?? {}), ...(catalogue.exterieurs ?? {}) } as Record<string, string>;
/** Libellé court d'un statut d'implémentation (l'explication complète du catalogue va dans l'infobulle). */
const statutLabel = (s: string): string =>
  ({
    verifie: tr('vérifié', 'verified'),
    teste_gemini: tr('testé par Gemini', 'tested by Gemini'),
    plausible: tr('plausible', 'plausible'),
    hypothese: tr('hypothèse', 'assumption'),
    saisi_main: tr('saisi à la main', 'hand-entered'),
    absent: tr('absent', 'missing'),
  })[s] ?? s;
/** Libellé lisible d'une zone cliquable de la silhouette (pièces et éléments extérieurs du catalogue). */
const partLabel = (part: string): string => partTexts[part] ?? part;
const CATEGORY_ORDER: readonly string[] = [
  'mouvement',
  'propulsion',
  'environnement',
  'structure',
  'pilotage',
  'sol',
  'retour',
  'calcul',
];

function matchesPart(ph: CataloguePhenomenon, part: string): boolean {
  if (part === 'barge') {
    return ph.exterieurs.includes('barge') || ph.exterieurs.includes('table') || ph.exterieurs.includes('pinces');
  }
  if (part === 'tour') {
    return ph.exterieurs.includes('tour') || ph.exterieurs.includes('pinces');
  }
  if (part === 'centrale_inertielle') {
    return ph.pieces.includes('centrale_inertielle') || ph.pieces.includes('ordinateur');
  }
  if (part === 'reservoir_lox') {
    return ph.pieces.includes('reservoir_lox') || ph.pieces.includes('reservoir_ch4') || ph.pieces.includes('cloisons');
  }
  if (part === 'actionneurs_tvc') {
    return ph.pieces.includes('actionneurs_tvc') || ph.pieces.includes('cardan');
  }
  return ph.pieces.includes(part) || ph.exterieurs.includes(part);
}

const ALL_SVG_PARTS = [
  'coiffe',
  'centrale_inertielle',
  'grid_fins',
  'reservoir_lox',
  'structure',
  'actionneurs_tvc',
  'jambes',
  'tuyere',
  'jet',
  'barge',
  'tour',
];

function getBindingValue(cfg: PhysicsExplorerConfigureModel, b: PhysicsToggleBinding): boolean {
  if (b.kind === 'notch') return cfg.useNotch;
  if (b.kind === 'return') return cfg.returnPhysicsFlags[b.key as keyof ReturnPhysicsFlags];
  return Boolean(cfg.physicsFlags[b.key as keyof PhysicsFlags]);
}

function applyBindingValue(
  cfg: PhysicsExplorerConfigureModel,
  b: PhysicsToggleBinding,
  val: boolean,
): { physicsFlags: PhysicsFlags; returnPhysicsFlags: ReturnPhysicsFlags; useNotch: boolean } {
  if (b.kind === 'notch') {
    return { physicsFlags: { ...cfg.physicsFlags }, returnPhysicsFlags: { ...cfg.returnPhysicsFlags }, useNotch: val };
  }
  if (b.kind === 'return') {
    return {
      physicsFlags: { ...cfg.physicsFlags },
      returnPhysicsFlags: { ...cfg.returnPhysicsFlags, [b.key]: val },
      useNotch: cfg.useNotch,
    };
  }
  return {
    physicsFlags: { ...cfg.physicsFlags, [b.key]: val },
    returnPhysicsFlags: { ...cfg.returnPhysicsFlags },
    useNotch: cfg.useNotch,
  };
}

function computeDisabledParts(
  cfg: PhysicsExplorerConfigureModel | undefined,
  supportsReturn: boolean,
): ReadonlySet<string> {
  const off = new Set<string>();
  if (!cfg) return off;
  if (!cfg.physicsFlags.slosh3D) off.add('reservoir_lox');
  if (!cfg.physicsFlags.emaActuator5thOrder) off.add('actionneurs_tvc');
  if (!cfg.physicsFlags.padHoldDown) {
    off.add('tour');
    if (!supportsReturn) off.add('barge');
  }
  if (!cfg.physicsFlags.imuModalSlope && !cfg.useNotch) off.add('centrale_inertielle');
  if (supportsReturn && !cfg.returnPhysicsFlags.enableGridFinTransonicLoss) off.add('grid_fins');
  return off;
}

export interface PhysicsExplorerController {
  render: (nextOpts?: Partial<PhysicsExplorerOptions>) => void;
}

/**
 * Monte l'explorateur physique 3 colonnes unifié dans `root` :
 * - Colonne 1 : silhouette SVG spécifique au véhicule + calques physiques illustrés + filtre clic zone
 * - Colonne 2 : liste des phénomènes du catalogue (31 au 19/12/2026) (avec cases à cocher réelles en mode `configure`)
 * - Colonne 3 : fiche pédagogique complète (explication, équations KaTeX, code TS vérifié, audit couplage)
 */
export function mountPhysicsExplorer(
  root: HTMLElement,
  initialOpts: PhysicsExplorerOptions,
): PhysicsExplorerController {
  let opts: PhysicsExplorerOptions = { ...initialOpts };
  let activePart: string | null = initialOpts.initialActivePart ?? null;
  let selectedId: string = initialOpts.initialPhenomenonId ?? 'flexion';
  const initCat = phenomenes.find((p) => p.id === selectedId)?.categorie ?? 'structure';
  const openCategories = initialOpts.openCategories ?? new Set<string>([initCat, 'structure', 'pilotage']);
  if (!initialOpts.openCategories && initialOpts.vehicleId === 'veh-falcon9-b5') {
    openCategories.add('retour');
  }

  const render = (patch?: Partial<PhysicsExplorerOptions>): void => {
    if (patch) opts = { ...opts, ...patch };
    const isConfig = opts.mode === 'configure' && Boolean(opts.configure);
    const cfg = opts.configure;
    const supportsReturn = opts.vehicleId === 'veh-falcon9-b5';

    // Audit en direct du graphe d'interfaces
    const useN2Graph =
      !cfg || cfg.physicsFlags.windAndDryden || cfg.physicsFlags.emaActuator5thOrder || cfg.physicsFlags.flexBending3D;
    const audit = useN2Graph
      ? auditInterfaceGraph(KERNEL_N2_SUBSYSTEM_MANIFESTS, KERNEL_N2_EXTERNAL_INPUTS, KERNEL_N2_EXTERNAL_OUTPUTS)
      : auditInterfaceGraph(KERNEL_N1_SUBSYSTEM_MANIFESTS, KERNEL_N1_EXTERNAL_INPUTS, KERNEL_N1_EXTERNAL_OUTPUTS);
    opts.onAuditSummary?.({
      ok: audit.ok,
      subsystemsCount: audit.subsystemsCount,
      signalsCount: audit.signalsCount,
      issuesCount: audit.issues.length,
    });

    const warnings: string[] = [];
    if (cfg) {
      if (cfg.physicsFlags.distributedAeroFlex && (!cfg.physicsFlags.flexBending3D || !cfg.physicsFlags.atmosphere)) {
        warnings.push(tr('Charges aéro D1 (6 tronçons) requiert Flexion structurale et Atmosphère US76.', 'Aero loads D1 (6 sections) require Structural flexure and the US76 atmosphere.'));
      }
      if (!cfg.physicsFlags.earthRotation) {
        warnings.push(tr('Terre sans rotation : une chute n\u2019est plus verticale (plus de force centrifuge, donc une dérive vers le Nord d\u2019environ 0,24 m/s en 14 s à 45° de latitude). Ce n\u2019est pas un bogue.', 'Earth without rotation: a fall is no longer vertical (no centrifugal force, hence a drift towards the north of about 0.24 m/s over 14 s at 45° latitude). This is not a bug.'));
      }
      if (cfg.physicsFlags.imuModalSlope && !cfg.physicsFlags.flexBending3D) {
        warnings.push(tr('Les pentes modales IMU nécessitent l’activation de la Flexion structurale.', 'IMU modal slopes require Structural flexure to be enabled.'));
      }
    }

    const filtered = activePart ? phenomenes.filter((p) => matchesPart(p, activePart!)) : phenomenes;
    const current = filtered.find((p) => p.id === selectedId) ?? filtered[0] ?? phenomenes[0]!;
    selectedId = current.id;

    const highlightedParts = new Set<string>(ALL_SVG_PARTS.filter((part) => matchesPart(current, part)));
    const disabledParts = computeDisabledParts(cfg, supportsReturn);

    const activeFlagCount = cfg
      ? Object.values(cfg.physicsFlags).filter((v) => v === true).length +
        (supportsReturn ? Object.values(cfg.returnPhysicsFlags).filter((v) => v === true).length : 0) +
        (cfg.useNotch ? 1 : 0)
      : 0;

    const topBarHtml = isConfig
      ? `
        <div class="panel" style="margin-bottom: 1rem;">
          <div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:0.6rem;">
            <div>
              <h2 style="margin:0;">${tr('2b. Choix des physiques embarquées (cocher / décocher)', '2b. Choice of onboard physics (check / uncheck)')}</h2>
              <div class="muted" style="font-size:0.8rem;">
                ${tr(`Cliquez une zone de la fusée pour filtrer, cochez/décochez les modèles actifs (${activeFlagCount} drapeaux actifs) et inspectez leurs équations.`, `Click a zone of the rocket to filter, check/uncheck the active models (${activeFlagCount} active flags) and inspect their equations.`)}
              </div>
            </div>
            <div style="display:flex; gap:0.4rem; flex-wrap:wrap; align-items:center;">
              <button id="exp-preset-n1">${tr('Preset N1 (Rigide)', 'Preset N1 (Rigid)')}</button>
              <button id="exp-preset-n2">${tr('Preset N2 (Réaliste)', 'Preset N2 (Realistic)')}</button>
              <button id="exp-preset-n3" class="primary">${tr('Preset N3 (Complet + D1)', 'Preset N3 (Full + D1)')}</button>
              <span class="badge ${audit.ok ? 'ok' : 'err'}">${tr('COUPLAGE', 'COUPLING')} ${audit.ok ? 'OK' : 'ERR'} (${audit.subsystemsCount} ${tr('mod.', 'mod.')} / ${audit.signalsCount} ${tr('sig.', 'sig.')})</span>
            </div>
          </div>
          ${
            warnings.length > 0
              ? `<div style="margin-top:0.6rem; padding:0.45rem 0.65rem; border-radius:6px; border:1px solid rgba(251,191,36,0.45); background:rgba(251,191,36,0.1); color:#fde68a; font-size:0.78rem;">⚠ ${warnings.join(' · ')}</div>`
              : ''
          }
        </div>`
      : '';

    const vehicleSwitchHtml = opts.allowVehicleSwitch
      ? `
        <div style="display:flex; gap:0.35rem; margin-bottom:0.6rem;">
          <button class="exp-veh-btn ${opts.vehicleId === 'veh-falcon9-b5' ? 'primary' : ''}" data-veh="veh-falcon9-b5" style="flex:1; font-size:0.75rem; padding:0.35rem 0.45rem;">Falcon 9 Block 5</button>
          <button class="exp-veh-btn ${opts.vehicleId === 'veh-generique-n2' ? 'primary' : ''}" data-veh="veh-generique-n2" style="flex:1; font-size:0.75rem; padding:0.35rem 0.45rem;">${tr('Micro-lanceur N2', 'Micro-launcher N2')}</button>
        </div>`
      : `<div class="muted mono" style="font-size:0.74rem; margin-bottom:0.45rem;">${tr('Lanceur du cas', 'Case launcher')} : <strong>${opts.vehicleId === 'veh-falcon9-b5' ? 'Falcon 9 Block 5' : tr('Micro-lanceur générique N2', 'Generic micro-launcher N2')}</strong></div>`;

    const renderPhenItem = (ph: CataloguePhenomenon): string => {
      const bindings = PHENOMENON_BINDINGS[ph.id] ?? [];
      const isReturnOnly = RETURN_ONLY_PHENOMENA.has(ph.id);
      const unsupported = isReturnOnly && !supportsReturn;
      const isSelected = ph.id === selectedId;

      let controlHtml = '';
      if (isConfig && cfg) {
        if (unsupported) {
          controlHtml = `<span class="badge" style="opacity:0.65; font-size:0.64rem;">${tr('NON ÉQUIPÉ', 'NOT FITTED')}</span>`;
        } else if (bindings.length === 0) {
          controlHtml = `<span class="badge ok" title="${tr('Modèle du socle toujours actif', 'Core model, always active')}" style="font-size:0.64rem;">${tr('SOCLE', 'CORE')}</span>`;
        } else {
          const allOn = bindings.every((b) => getBindingValue(cfg, b));
          const someOn = bindings.some((b) => getBindingValue(cfg, b));
          controlHtml = `<input type="checkbox" class="exp-master-cb" data-ph="${ph.id}" ${allOn ? 'checked' : ''} ${!allOn && someOn ? 'data-indeterminate="1"' : ''} title="${tr('Activer / désactiver dans le noyau', 'Enable / disable in the kernel')}" />`;
        }
      }

      const subPillsHtml =
        isConfig && cfg && !unsupported && bindings.length > 1
          ? `<div style="display:flex; gap:0.45rem; flex-wrap:wrap; margin-top:0.32rem;">
              ${bindings
                .map(
                  (b, idx) => `
                <label class="exp-sub-toggle" style="display:inline-flex; align-items:center; gap:0.25rem; font-size:0.7rem; color:var(--muted); background:rgba(15,23,42,0.75); border:1px solid var(--border); border-radius:4px; padding:0.12rem 0.36rem; cursor:pointer;">
                  <input type="checkbox" class="exp-sub-cb" data-ph="${ph.id}" data-bidx="${idx}" ${getBindingValue(cfg, b) ? 'checked' : ''} />
                  <span>${b.shortLabel}</span>
                </label>`,
                )
                .join('')}
             </div>`
          : '';

      const anyOff =
        isConfig && cfg && !unsupported && bindings.length > 0 && bindings.every((b) => !getBindingValue(cfg, b));

      return `
        <div class="ph-item ${isSelected ? 'active' : ''}" data-ph="${ph.id}" style="opacity:${unsupported ? '0.48' : anyOff ? '0.68' : '1'};">
          <div style="display:flex; justify-content:space-between; align-items:flex-start; gap:0.45rem;">
            <div style="flex:1; min-width:0;">
              <div class="title">${ph.titre}</div>
              <div class="meta"><span>${categories[ph.categorie] ?? ph.categorie}</span><span class="mono">${String(ph.niveau) === 'calcul' ? tr('calcul', 'computation') : ph.niveau}</span></div>
            </div>
            <div style="flex-shrink:0; padding-top:0.1rem;">${controlHtml}</div>
          </div>
          ${subPillsHtml}
        </div>`;
    };

    // Regroupement par catégorie dans des accordéons <details>
    const groupedCats = CATEGORY_ORDER.filter((catKey) => filtered.some((p) => p.categorie === catKey));
    for (const p of filtered) {
      if (!groupedCats.includes(p.categorie)) groupedCats.push(p.categorie);
    }

    const listHtml = groupedCats
      .map((catKey) => {
        const items = filtered.filter((p) => p.categorie === catKey);
        const catLabel = categories[catKey] ?? catKey;
        const isOpen = Boolean(activePart) || openCategories.has(catKey) || items.some((p) => p.id === selectedId);

        let badgeHtml = `<span class="badge">${items.length}</span>`;
        if (isConfig && cfg) {
          if (catKey === 'retour' && !supportsReturn) {
            badgeHtml = `<span class="badge" style="opacity:0.65;">${tr('NON ÉQUIPÉ', 'NOT FITTED')}</span>`;
          } else {
            const toggleBindings = items.flatMap((p) => PHENOMENON_BINDINGS[p.id] ?? []);
            if (toggleBindings.length === 0) {
              badgeHtml = `<span class="badge ok">${items.length} ${tr('SOCLE', 'CORE')}</span>`;
            } else {
              const onCount = toggleBindings.filter((b) => getBindingValue(cfg, b)).length;
              badgeHtml = `<span class="badge ${onCount === toggleBindings.length ? 'ok' : onCount > 0 ? 'warn' : ''}">${onCount}/${toggleBindings.length}</span>`;
            }
          }
        }

        return `
          <details class="ph-group" data-cat="${catKey}" ${isOpen ? 'open' : ''}>
            <summary>
              <span><span class="ph-chev">▶</span>${catLabel}</span>
              ${badgeHtml}
            </summary>
            <div class="ph-group-body">
              ${items.map(renderPhenItem).join('')}
            </div>
          </details>`;
      })
      .join('');

    const currentBindings = PHENOMENON_BINDINGS[current.id] ?? [];
    const currentUnsupported = RETURN_ONLY_PHENOMENA.has(current.id) && !supportsReturn;
    const detailStatusBanner =
      isConfig && cfg
        ? currentUnsupported
          ? `<div style="margin-bottom:0.65rem; padding:0.45rem 0.65rem; border-radius:6px; border:1px solid var(--border); background:var(--surface-2); font-size:0.78rem;" class="muted">${tr('Non équipé sur le Micro-lanceur générique (disponible sur Falcon 9 Block 5).', 'Not fitted on the generic micro-launcher (available on Falcon 9 Block 5).')}</div>`
          : currentBindings.length === 0
            ? `<div style="margin-bottom:0.65rem; padding:0.45rem 0.65rem; border-radius:6px; border:1px solid rgba(52,211,153,0.35); background:rgba(52,211,153,0.08); font-size:0.78rem; color:#a7f3d0;"><strong>${tr('Socle fondamental actif', 'Core model active')}</strong> — ${tr('toujours exécuté par le noyau.', 'always run by the kernel.')}</div>`
            : `<div style="margin-bottom:0.65rem; display:flex; gap:0.5rem; flex-wrap:wrap; align-items:center; padding:0.45rem 0.65rem; border-radius:6px; border:1px solid rgba(56,189,248,0.35); background:rgba(56,189,248,0.08); font-size:0.78rem;">
                 <strong>${tr('Drapeaux noyau', 'Kernel flags')} :</strong>
                 ${currentBindings
                   .map(
                     (b, idx) => `
                   <label style="display:inline-flex; align-items:center; gap:0.3rem; cursor:pointer;">
                     <input type="checkbox" class="exp-det-cb" data-ph="${current.id}" data-bidx="${idx}" ${getBindingValue(cfg, b) ? 'checked' : ''} />
                     <code class="mono">${b.key}</code> (${b.shortLabel})
                   </label>`,
                   )
                   .join('')}
               </div>`
        : '';

    const equationsHtml = current.equations
      .map((e) => {
        const rendered = katex.renderToString(e.latex, {
          displayMode: true,
          throwOnError: false,
          strict: 'ignore',
        });
        return `<div class="eq-box"><div class="eq-math">${rendered}</div><div class="muted" style="margin-top:0.3rem; font-size:0.8rem;">${e.lecture}</div></div>`;
      })
      .join('');

    const implHtml =
      `<table class="impl"><thead><tr><th>${tr('Auteur', 'Author')}</th><th>${tr('Fichier : ligne', 'File: line')}</th><th>${tr('Symbole', 'Symbol')}</th><th>${tr('Statut', 'Status')}</th></tr></thead><tbody>` +
      current.implementations
        .map(
          (im) =>
            `<tr><td>${im.auteur} (${im.version})</td><td class="mono">${im.fichier}:${im.ligne}</td>` +
            `<td class="mono">${im.symbole}</td><td><span class="badge ${im.statut === 'verifie' ? 'ok' : 'warn'}" title="${statutTexts[im.statut] ?? ''}">${statutLabel(im.statut)}</span></td></tr>`,
        )
        .join('') +
      '</tbody></table>' +
      (current.verifications.length > 0
        ? `<p class="muted" style="margin-top:0.6rem; font-size:0.82rem;"><strong>${tr('Vérifications', 'Checks')} :</strong> ${current.verifications.join(' ')}</p>`
        : '') +
      (current.limites.length > 0
        ? `<p class="muted" style="font-size:0.82rem;"><strong>${tr('Limites', 'Limits')} :</strong> ${current.limites.join(' ')}</p>`
        : '');

    root.innerHTML = `
      ${topBarHtml}
      <div class="ph-explorer-layout">
        <section class="panel">
          <h2 style="margin-top:0;">${tr('Lanceur interactif (cliquer une zone)', 'Interactive launcher (click a zone)')}</h2>
          ${vehicleSwitchHtml}
          <div id="exp-svg-wrap">
            ${renderRocketSketchSvg({
              vehicleId: opts.vehicleId,
              selectedPhenomenonId: current.id,
              highlightedParts,
              disabledParts,
            })}
          </div>
          <div style="margin-top:0.65rem; display:flex; justify-content:space-between; align-items:center; gap:0.5rem;">
            <span class="muted" style="font-size:0.78rem;">${activePart ? `${tr('Filtre :', 'Filter:')} ${partLabel(activePart)} (${filtered.length})` : `${tr('Filtre : tous', 'Filter: all')} (${filtered.length})`}</span>
            <button id="exp-btn-clear" style="font-size:0.76rem;">${tr('Tout afficher', 'Show all')}</button>
          </div>
        </section>

        <section class="panel" style="max-height:76vh; overflow-y:auto;">
          <div style="display:flex; justify-content:space-between; align-items:center; gap:0.4rem; margin-bottom:0.55rem;">
            <h2 style="margin:0;">${tr('Phénomènes', 'Phenomena')} (${filtered.length})</h2>
            <div style="display:flex; gap:0.28rem;">
              <button id="exp-expand-all" style="font-size:0.68rem; padding:0.2rem 0.42rem;">${tr('Tout déplier', 'Expand all')}</button>
              <button id="exp-collapse-all" style="font-size:0.68rem; padding:0.2rem 0.42rem;">${tr('Replier', 'Collapse')}</button>
            </div>
          </div>
          <div id="exp-ph-list">${listHtml}</div>
        </section>

        <section class="panel">
          <h2 style="margin-top:0;">${current.titre} <span class="badge">${current.niveau}</span></h2>
          ${detailStatusBanner}
          <p class="muted" style="margin-top:0;">${current.en_bref}</p>
          <p style="font-size:0.88rem;">${current.explication}</p>
          <h3>${tr('Équations', 'Equations')}</h3>
          ${equationsHtml}
          <h3>${tr('Implémentations vérifiées', 'Verified implementations')}</h3>
          ${implHtml}
          <div id="exp-verification-mount" data-ph="${current.id}"></div>
          <h3 style="margin-top:1rem;">${tr("Preuve en direct : Graphe d'interfaces", 'Live proof: interface graph')}</h3>
          <div class="mono muted" style="font-size:0.78rem;">
            auditInterfaceGraph(${useN2Graph ? 'KERNEL_N2' : 'KERNEL_N1'}) → <strong>${audit.ok ? 'PASS' : 'FAIL'}</strong>
            (${audit.subsystemsCount} ${tr('sous-systèmes', 'subsystems')}, ${audit.signalsCount} ${tr('signaux typés', 'typed signals')}, ${audit.issues.length} ${audit.issues.length > 1 ? tr('défauts', 'defects') : tr('défaut', 'defect')}).
          </div>
        </section>
      </div>
    `;

    // Page de vérification détaillée (prototype : physiques ayant un fichier catalogue/verifications/<id>.json)
    const verifMount = root.querySelector<HTMLElement>('#exp-verification-mount');
    if (verifMount && hasVerification(current.id)) mountVerification(verifMount, current.id);

    // Indeterminate checkboxes
    root.querySelectorAll<HTMLInputElement>('input[data-indeterminate="1"]').forEach((cb) => {
      cb.indeterminate = true;
    });

    // Suivi état ouvert/fermé des accordéons
    root.querySelectorAll<HTMLDetailsElement>('details.ph-group').forEach((det) => {
      det.addEventListener('toggle', () => {
        const c = det.dataset.cat;
        if (!c) return;
        if (det.open) openCategories.add(c);
        else openCategories.delete(c);
      });
    });

    root.querySelector('#exp-expand-all')?.addEventListener('click', () => {
      for (const c of groupedCats) openCategories.add(c);
      root.querySelectorAll<HTMLDetailsElement>('details.ph-group').forEach((d) => {
        d.open = true;
      });
    });

    root.querySelector('#exp-collapse-all')?.addEventListener('click', () => {
      openCategories.clear();
      root.querySelectorAll<HTMLDetailsElement>('details.ph-group').forEach((d) => {
        d.open = false;
      });
    });

    // Click zones on SVG (également au clavier : Tab puis Entrée ou Espace)
    root.querySelectorAll<SVGElement>('.rocket-part').forEach((node) => {
      const part = node.dataset.part ?? '';
      node.setAttribute('role', 'button');
      node.setAttribute('tabindex', '0');
      node.setAttribute('aria-label', tr(`Filtrer sur : ${partLabel(part)}`, `Filter on: ${partLabel(part)}`));
      if (!node.querySelector('title')) {
        const t = document.createElementNS('http://www.w3.org/2000/svg', 'title');
        t.textContent = partLabel(part);
        node.prepend(t);
      }
      const choose = (): void => {
        activePart = node.dataset.part ?? null;
        opts.onSelectionChange?.({ selectedId, activePart });
        render();
      };
      node.addEventListener('click', choose);
      node.addEventListener('keydown', (ev) => {
        const k = (ev as KeyboardEvent).key;
        if (k === 'Enter' || k === ' ') {
          ev.preventDefault();
          choose();
        }
      });
    });

    root.querySelector('#exp-btn-clear')?.addEventListener('click', () => {
      activePart = null;
      opts.onSelectionChange?.({ selectedId, activePart });
      render();
    });

    // Vehicle switch (browse mode only)
    root.querySelectorAll<HTMLButtonElement>('.exp-veh-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const nextVeh = btn.dataset.veh as SketchVehicleId;
        if (nextVeh !== opts.vehicleId) {
          activePart = null;
          opts = { ...opts, vehicleId: nextVeh };
          opts.onVehicleChange?.(nextVeh);
          opts.onSelectionChange?.({ selectedId, activePart });
          render();
        }
      });
    });

    // Click phenomenon row
    root.querySelectorAll<HTMLElement>('.ph-item').forEach((row) => {
      row.addEventListener('click', (ev) => {
        const target = ev.target as HTMLElement;
        if (target.tagName === 'INPUT' || target.closest('label.exp-sub-toggle')) return;
        selectedId = row.dataset.ph ?? selectedId;
        opts.onSelectionChange?.({ selectedId, activePart });
        render();
      });
    });

    // Presets & Checkboxes in configure mode
    if (isConfig && cfg) {
      root.querySelector('#exp-preset-n1')?.addEventListener('click', () => {
        cfg.onUpdate({
          physicsFlags: { ...PRESET_PHYSICS_N1 },
          returnPhysicsFlags: { ...cfg.returnPhysicsFlags },
          useNotch: false,
        });
      });
      root.querySelector('#exp-preset-n2')?.addEventListener('click', () => {
        cfg.onUpdate({
          physicsFlags: { ...PRESET_PHYSICS_N2 },
          returnPhysicsFlags: { ...cfg.returnPhysicsFlags },
          useNotch: true,
        });
      });
      root.querySelector('#exp-preset-n3')?.addEventListener('click', () => {
        cfg.onUpdate({
          physicsFlags: { ...PRESET_PHYSICS_N3 },
          returnPhysicsFlags: { ...DEFAULT_RETURN_PHYSICS_FLAGS },
          useNotch: true,
        });
      });

      root.querySelectorAll<HTMLInputElement>('.exp-master-cb').forEach((cb) => {
        cb.addEventListener('click', (ev) => ev.stopPropagation());
        cb.addEventListener('change', () => {
          const phId = cb.dataset.ph!;
          const bindings = PHENOMENON_BINDINGS[phId] ?? [];
          selectedId = phId;
          opts.onSelectionChange?.({ selectedId, activePart });
          let next = {
            physicsFlags: { ...cfg.physicsFlags },
            returnPhysicsFlags: { ...cfg.returnPhysicsFlags },
            useNotch: cfg.useNotch,
          };
          for (const b of bindings) {
            next = applyBindingValue({ ...cfg, ...next }, b, cb.checked);
          }
          cfg.onUpdate(next);
        });
      });

      root.querySelectorAll<HTMLInputElement>('.exp-sub-cb, .exp-det-cb').forEach((cb) => {
        cb.addEventListener('click', (ev) => ev.stopPropagation());
        cb.addEventListener('change', () => {
          const phId = cb.dataset.ph!;
          const bIdx = Number(cb.dataset.bidx);
          const binding = (PHENOMENON_BINDINGS[phId] ?? [])[bIdx];
          if (!binding) return;
          selectedId = phId;
          opts.onSelectionChange?.({ selectedId, activePart });
          const next = applyBindingValue(cfg, binding, cb.checked);
          cfg.onUpdate(next);
        });
      });
    }
  };

  render();
  return { render };
}
