import * as THREE from 'three';
import { SimViewController } from '../../shared/sim_views.js';
import {
  EarthOrbitalView,
  createWorldScaleGuides,
  type EarthTelemetrySample,
} from '../../shared/earth_scale_scene.js';
import {
  RocketCombustionVisuals,
  type CombustionVisualInput,
} from '../../shared/rocket_plume.js';
import { mountHeaderMusicPlayer } from '../../shared/music_player.js';
import { applyStaticI18n } from '../../shared/i18n_dom.js';

// MODE LECTURE SEULE MOBILE (?ro=1&study=…&mode=…&lang=…) : la page est affichée dans une iframe de l'app mobile.
// Même scène 3D, même noyau, mêmes paramètres par défaut que sur ordinateur ; seuls les réglages sont masqués (ro.css).
const roParams = new URLSearchParams(window.location.search);
const RO = roParams.get('ro') === '1';
const RO_STUDY = roParams.get('study') ?? 'study-f9-mission-complete';
const RO_MODE_PARAM = roParams.get('mode');
const RO_DEFAULT_SPEED = 2;
if (RO) {
  document.body.classList.add('ro');
  applyStaticI18n();
} else {
  mountHeaderMusicPlayer();
}
import {
  DEFAULT_N1_FLAGS,
  DIAG_INDEX,
  RAD_TO_DEG,
  STATE_INDEX,
  parsePropulsionTableSpec,
  parseVehicleSpec,
  tr,
  type ArtifactNode,
  type AscentRegulatorParams,
  type LandingRegulatorParams,
  type ScenarioSpec,
} from '@projetfusee/specs';
import {
  CoupledFlexibleRocket,
  DEFAULT_EMA_PARAMS,
  EmaActuator5thOrder,
  RocketKernel,
  buildFalcon9AscentPropulsionTable,
  computeNominalReturnReference,
  deriveFlexParamsFromVehicle,
  simulateFullReturn,
  simulateLandingBurn,
  type FullReturnResult,
  type LandingBurnResult,
} from '@projetfusee/kernel';
import {
  ConvexFreeTfGuidance,
  GravityTurnController,
  SpringClosedFormGuidance,
  VerticalHoverslamGuidance,
  createLandingGuidanceFromParams,
} from '@projetfusee/gnc';
import {
  DEFAULT_FALCON9_ASCENT_PARAMS,
  DEFAULT_FALCON9_LANDING_CONVEX_PARAMS,
  createLiveParamSetArtifact,
  createSimRunArtifact,
  evaluateExactMargins17,
  runPrecomputeAscentBatchArtifacts,
  SWEEP_TO_F9_KP_SCALE,
  SWEEP_TO_F9_KD_SCALE,
  runPrecomputeLandingBatchArtifacts,
} from '@projetfusee/analysis';
import { loadArtifacts, saveArtifacts } from '../../shared/artifacts_client.js';

import f9Raw from '@data/vehicles/falcon9.json';
import genRaw from '@data/vehicles/generique.json';
import propGenRaw from '@data/tables/propulsion_0d_generique.json';
import gainsGenRaw from '@data/gnc/tvc_gains_generique.json';

const falcon9 = parseVehicleSpec(f9Raw);
const retSpec = falcon9.firstStageReturn!;
const propSpec = buildFalcon9AscentPropulsionTable(falcon9);
const nominalFullRef = computeNominalReturnReference(retSpec);

// Modèle 17 états Max-Q pour le suivi en direct des 4 marges aéroservoélastiques
const vehGen = parseVehicleSpec(genRaw);
const propGen = parsePropulsionTableSpec(propGenRaw);
const fn2 = gainsGenRaw.phases.vol_n2;
const ptMaxQ = fn2.points_de_vol.find((p: { nom: string }) => p.nom === 'maxq')!;
const baseFlexMaxQ = deriveFlexParamsFromVehicle(vehGen, propGen, {
  massKg: ptMaxQ.masse_kg,
  pAmbPa: ptMaxQ.p_amb_pa,
  qDynPa: ptMaxQ.q_pa,
  vAirMS: ptMaxQ.v_m_s,
  throttle: ptMaxQ.poussee_frac,
});
const ema17 = new EmaActuator5thOrder(DEFAULT_EMA_PARAMS);

const el = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const viewport = el<HTMLDivElement>('viewport3d');

// ============================================================================
// 1. SCÈNE THREE.JS + DÔME ATMOSPHÉRIQUE DYNAMIQUE (purement graphique)
// ============================================================================

const scene = new THREE.Scene();
const fog = new THREE.FogExp2(0x8ec5ea, 0.00022);
scene.fog = fog;

const renderer = new THREE.WebGLRenderer({ antialias: true });
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
renderer.setSize(viewport.clientWidth, viewport.clientHeight);
viewport.appendChild(renderer.domElement);

const ambientLight = new THREE.AmbientLight(0xb8d8f2, 1.05);
scene.add(ambientLight);
const sun = new THREE.DirectionalLight(0xfff8eb, 1.45);
sun.position.set(160, 260, 140);
scene.add(sun);

const skyUniforms = {
  uAltKm: { value: 0.0 },
  uSunDir: { value: new THREE.Vector3(0.42, 0.58, 0.69).normalize() },
};
const skyDome = new THREE.Mesh(
  new THREE.SphereGeometry(28000, 40, 28),
  new THREE.ShaderMaterial({
    side: THREE.BackSide,
    depthWrite: false,
    fog: false,
    uniforms: skyUniforms,
    vertexShader: `
      varying vec3 vDir;
      void main() {
        vDir = normalize(position);
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: `
      uniform float uAltKm;
      uniform vec3 uSunDir;
      varying vec3 vDir;
      void main() {
        vec3 dir = normalize(vDir);
        float spaceFrac = clamp(uAltKm / 55.0, 0.0, 1.0);
        float stratoFrac = clamp(uAltKm / 22.0, 0.0, 1.0);
        float horizonDip = -0.015 - 0.16 * sqrt(clamp(uAltKm / 150.0, 0.0, 1.0));
        float elev = dir.y - horizonDip;

        vec3 zenithCol = mix(mix(vec3(0.14, 0.38, 0.72), vec3(0.03, 0.08, 0.22), stratoFrac), vec3(0.008, 0.014, 0.032), spaceFrac);
        vec3 horizonCol = mix(mix(vec3(0.66, 0.84, 0.96), vec3(0.30, 0.62, 0.90), stratoFrac), vec3(0.14, 0.44, 0.82), spaceFrac);
        vec3 groundCol = mix(vec3(0.06, 0.22, 0.40), vec3(0.03, 0.11, 0.26), spaceFrac);

        vec3 col;
        if (elev >= 0.0) {
          float t = pow(clamp(elev, 0.0, 1.0), mix(0.55, 0.16, spaceFrac));
          col = mix(horizonCol, zenithCol, t);
          float limb = exp(-elev * mix(7.0, 26.0, spaceFrac)) * mix(0.32, 0.65, spaceFrac);
          col += vec3(0.28, 0.58, 0.92) * limb;
        } else {
          float below = clamp(-elev * 5.5, 0.0, 1.0);
          col = mix(horizonCol * 0.78, groundCol, pow(below, 0.65));
        }

        float sunDot = max(dot(dir, uSunDir), 0.0);
        col += vec3(1.0, 0.93, 0.80) * pow(sunDot, 14.0) * mix(0.22, 0.08, spaceFrac);
        col += vec3(1.0, 0.97, 0.90) * pow(sunDot, 180.0) * 0.65;
        gl_FragColor = vec4(col, 1.0);
      }
    `,
  }),
);
skyDome.renderOrder = -2;
scene.add(skyDome);

const starCount = 1500;
const starPositions = new Float32Array(starCount * 3);
let starSeed = 133791;
const nextStarRand = () => {
  starSeed = (starSeed * 1664525 + 1013904223) >>> 0;
  return starSeed / 4294967296;
};
for (let i = 0; i < starCount; i += 1) {
  const u = nextStarRand();
  const v = nextStarRand();
  const theta = 2.0 * Math.PI * u;
  const phi = Math.acos(2.0 * v - 1.0);
  const r = 24000;
  starPositions[i * 3] = r * Math.sin(phi) * Math.cos(theta);
  starPositions[i * 3 + 1] = r * Math.cos(phi);
  starPositions[i * 3 + 2] = r * Math.sin(phi) * Math.sin(theta);
}
const starGeo = new THREE.BufferGeometry();
starGeo.setAttribute('position', new THREE.BufferAttribute(starPositions, 3));
const starMat = new THREE.PointsMaterial({
  color: 0xe8f1ff,
  size: 42,
  sizeAttenuation: true,
  transparent: true,
  opacity: 0.0,
  depthWrite: false,
  fog: false,
});
const starField = new THREE.Points(starGeo, starMat);
starField.renderOrder = -1;
scene.add(starField);

const cloudGroup = new THREE.Group();
const cloudMat = new THREE.MeshBasicMaterial({
  color: 0xdbeafe,
  transparent: true,
  opacity: 0.22,
  depthWrite: false,
  side: THREE.DoubleSide,
});
for (let i = 0; i < 42; i += 1) {
  const rad = 55 + nextStarRand() * 140;
  const puff = new THREE.Mesh(new THREE.CircleGeometry(rad, 16), cloudMat);
  puff.rotation.x = -Math.PI / 2;
  const ang = nextStarRand() * Math.PI * 2;
  const dist = 160 + nextStarRand() * 2400;
  puff.position.set(Math.cos(ang) * dist, 160 + (nextStarRand() - 0.5) * 45, Math.sin(ang) * dist);
  cloudGroup.add(puff);
}
scene.add(cloudGroup);

const dayFogColor = new THREE.Color(0x9bcce9);
const stratoFogColor = new THREE.Color(0x1f4978);
const spaceFogColor = new THREE.Color(0x050b18);
const dayAmbientColor = new THREE.Color(0xb8d8f2);
const spaceAmbientColor = new THREE.Color(0x4b6588);

function updateAtmosphereBackdrop(altM: number): void {
  const altKm = Math.max(0.0, altM / 1000.0);
  const stratoFrac = Math.min(1.0, altKm / 20.0);
  const spaceFrac = Math.min(1.0, altKm / 55.0);
  skyUniforms.uAltKm.value = altKm;
  starMat.opacity = Math.max(0.0, Math.min(0.92, (altKm - 8.0) / 35.0));
  fog.color.copy(dayFogColor).lerp(stratoFogColor, stratoFrac).lerp(spaceFogColor, spaceFrac);
  fog.density = 0.00022 * Math.pow(1.0 - Math.min(1.0, altKm / 30.0), 1.6);
  ambientLight.color.copy(dayAmbientColor).lerp(spaceAmbientColor, spaceFrac);
  ambientLight.intensity = 1.05 - 0.5 * spaceFrac;
  sun.intensity = 1.45 + 0.25 * spaceFrac;
  cloudMat.opacity = 0.22 * (1.0 - Math.min(1.0, altKm / 35.0));
}

const trajGeom = new THREE.BufferGeometry();
const trajLine = new THREE.Line(
  trajGeom,
  new THREE.LineBasicMaterial({ color: 0x22d3ee, transparent: true, opacity: 0.95, fog: false }),
);
trajLine.frustumCulled = false;
trajLine.renderOrder = 3;
scene.add(trajLine);
const trajPoints = new THREE.Points(
  trajGeom,
  new THREE.PointsMaterial({ color: 0x7dd3fc, size: 4.5, sizeAttenuation: false, transparent: true, opacity: 0.9, fog: false }),
);
trajPoints.frustumCulled = false;

/**
 * Trace de trajectoire à capacité extensible : BufferGeometry.setFromPoints ne fait plus grandir un attribut déjà créé
 * (Three.js avertit « Buffer size too small » et la trace cessait de s'allonger pendant l'ascension).
 */
function setTrajectoryPoints(pts: readonly THREE.Vector3[]): void {
  let attr = trajGeom.getAttribute('position') as THREE.BufferAttribute | undefined;
  if (!attr || attr.count < pts.length) {
    const capacity = Math.max(1024, 2 ** Math.ceil(Math.log2(Math.max(pts.length, 1))));
    attr = new THREE.BufferAttribute(new Float32Array(capacity * 3), 3);
    attr.setUsage(THREE.DynamicDrawUsage);
    trajGeom.dispose();
    trajGeom.setAttribute('position', attr);
  }
  const arr = attr.array as Float32Array;
  for (let i = 0; i < pts.length; i += 1) {
    const v = pts[i]!;
    arr[i * 3] = v.x;
    arr[i * 3 + 1] = v.y;
    arr[i * 3 + 2] = v.z;
  }
  attr.needsUpdate = true;
  trajGeom.setDrawRange(0, pts.length);
}
trajPoints.renderOrder = 4;
scene.add(trajPoints);

const cockpitEarthView = new EarthOrbitalView();
let cockpitCurrentAltM = 0;
let cockpitEarthSample: EarthTelemetrySample | null = null;
let ascentEarthPoints: THREE.Vector3[] = [];
let fullEarthPoints: THREE.Vector3[] = [];
let hoverEarthPoints: THREE.Vector3[] = [];

const cockpitHudEls = Array.from(document.querySelectorAll<HTMLElement>('.hud-top, .attitude-dial'));
const cockpitViewCtrl = new SimViewController({
  container: viewport,
  renderer,
  scene,
  earthView: cockpitEarthView,
  initialMode: 'z',
  initialOrtho: true,
  initialTrace: true,
  initialHud: true,
  backgroundObjects: [skyDome, starField],
  trajectoryObjects: [trajLine, trajPoints],
  hudElements: cockpitHudEls,
  fullscreenTarget: viewport.parentElement ?? viewport,
  onBeforeCameraRender: (cam) => {
    skyDome.position.copy(cam.position);
    starField.position.copy(cam.position);
  },
  onScaleModeChange: () => {
    if (mode === 'ascent') renderAscentFrame(lastAscentView);
    else if (mode === 'full_return') renderFullReturnFrame(fullPlayIdx);
    else if (mode === 'hoverslam') renderHoverslamFrame(hoverPlayIdx);
  },
});
const cockpitCamTarget = new THREE.Vector3(0, 20, 0);
let cockpitCamDist = 155;

const cockpitScaleGuides = createWorldScaleGuides();
scene.add(cockpitScaleGuides);

const ocean = new THREE.Mesh(
  new THREE.PlaneGeometry(32000, 32000),
  new THREE.MeshStandardMaterial({ color: 0x0f355c, roughness: 0.62, metalness: 0.18 }),
);
ocean.rotation.x = -Math.PI / 2;
scene.add(ocean);

const grid = new THREE.GridHelper(800, 40, 0x264166, 0x152740);
grid.position.y = 0.08;
scene.add(grid);

const barge = new THREE.Group();
const deck = new THREE.Mesh(
  new THREE.BoxGeometry(50, 2.2, 90),
  new THREE.MeshStandardMaterial({ color: 0x243247, roughness: 0.8 }),
);
deck.position.y = 1.1;
barge.add(deck);
const targetRing = new THREE.Mesh(
  new THREE.RingGeometry(11, 13, 36),
  new THREE.MeshBasicMaterial({ color: 0xfbbf24, side: THREE.DoubleSide }),
);
targetRing.rotation.x = -Math.PI / 2;
targetRing.position.y = 2.26;
barge.add(targetRing);
scene.add(barge);

const launchTower = new THREE.Mesh(
  new THREE.BoxGeometry(5, 65, 5),
  new THREE.MeshStandardMaterial({ color: 0x334155, roughness: 0.85 }),
);
launchTower.position.set(-14, 32.5, 0);
scene.add(launchTower);

const rocketGroup = new THREE.Group();
const bodyMat = new THREE.MeshStandardMaterial({ color: 0xe8edf5, roughness: 0.45, metalness: 0.25 });
const darkMat = new THREE.MeshStandardMaterial({ color: 0x1e293b, roughness: 0.5, metalness: 0.6 });
const stack = new THREE.Group();
stack.position.y = -18;
rocketGroup.add(stack);

const coreMesh = new THREE.Mesh(new THREE.CylinderGeometry(1.85, 1.85, 36, 24), bodyMat);
coreMesh.position.y = 18;
stack.add(coreMesh);
const interstage = new THREE.Mesh(new THREE.CylinderGeometry(1.88, 1.88, 5, 24), darkMat);
interstage.position.y = 38.5;
stack.add(interstage);

const upperStack = new THREE.Group();
const stage2 = new THREE.Mesh(new THREE.CylinderGeometry(1.85, 1.85, 13, 24), bodyMat);
stage2.position.y = 47.5;
upperStack.add(stage2);
const fairingBase = new THREE.Mesh(new THREE.CylinderGeometry(2.4, 1.88, 4, 24), bodyMat);
fairingBase.position.y = 56;
upperStack.add(fairingBase);
const fairingCone = new THREE.Mesh(new THREE.ConeGeometry(2.4, 11, 24), bodyMat);
fairingCone.position.y = 63.5;
upperStack.add(fairingCone);
stack.add(upperStack);

const gridFinsGroup = new THREE.Group();
for (let i = 0; i < 4; i += 1) {
  const ang = (i * Math.PI) / 2;
  const fin = new THREE.Mesh(new THREE.BoxGeometry(1.6, 0.35, 1.15), darkMat);
  fin.position.set(Math.cos(ang) * 2.55, 35.5, Math.sin(ang) * 2.55);
  fin.rotation.y = -ang;
  gridFinsGroup.add(fin);
}
stack.add(gridFinsGroup);

const legPivots: THREE.Group[] = [];
for (let i = 0; i < 4; i += 1) {
  const ang = (i * Math.PI) / 2 + Math.PI / 4;
  const holder = new THREE.Group();
  holder.position.set(Math.cos(ang) * 1.9, 4.6, Math.sin(ang) * 1.9);
  holder.rotation.y = -ang;
  const hinge = new THREE.Group();
  const legGeo = new THREE.BoxGeometry(0.42, 7.0, 0.42);
  legGeo.translate(0, 3.5, 0);
  hinge.add(new THREE.Mesh(legGeo, darkMat));
  holder.add(hinge);
  stack.add(holder);
  legPivots.push(hinge);
}
function setLegsDeployment(frac: number): void {
  const angle = -Math.max(0, Math.min(1, frac)) * 2.3;
  for (const h of legPivots) h.rotation.z = angle;
}

const nozzlePivot = new THREE.Group();
const nozzle = new THREE.Mesh(new THREE.ConeGeometry(1.2, 2.4, 18, 1, true), darkMat);
nozzle.position.y = -1.2;
nozzlePivot.add(nozzle);

const cockpitCombustionFx = new RocketCombustionVisuals({
  style: 'rp1-lox',
  vehicleScale: 1.0,
  nozzleOffsetY: -2.2,
  rcsY: 37.0,
  rcsRadius: 1.92,
  vaporConeY: 42.0,
  bodyRadius: 1.88,
});
nozzlePivot.add(cockpitCombustionFx.nozzleFxGroup);
stack.add(cockpitCombustionFx.bodyFxGroup);
scene.add(cockpitCombustionFx.groundParticles);
stack.add(nozzlePivot);
scene.add(rocketGroup);

let lastCockpitCombustion: CombustionVisualInput = {
  dtS: 0.016,
  firing: false,
  throttle: 0,
  nEngines: 9,
  pAmbPa: 101_325,
  altM: 0,
  mach: 0,
  qDynPa: 0,
  heatFluxKWm2: 0,
  isLanding: false,
  groundOriginX: 0,
  groundOriginZ: 0,
  rcsLeft: 0,
  rcsRight: 0,
  rcsFront: 0,
  rcsBack: 0,
  animateParticles: false,
};

// trajGeom / trajLine créés plus haut (avant cockpitViewCtrl) pour le bouton Trace ON/OFF.

// ============================================================================
// 2. ÉTAT DU BANC D'ESSAI UNIFIÉ (SIMULATION + RÉGULATEUR LIVE + ARTEFACTS)
// ============================================================================

type CockpitMode = 'ascent' | 'full_return' | 'hoverslam';
let mode: CockpitMode = 'ascent';
let playing = true;
let playSpeed = 5.0;

let allArtifacts: ArtifactNode[] = [];
let activeAscentParamId = 'param-ascent-f9-ref';
let activeLandingParamId = 'param-landing-convex-ref';
let ascentParams: AscentRegulatorParams = { ...DEFAULT_FALCON9_ASCENT_PARAMS };
let landingParams: LandingRegulatorParams = { ...DEFAULT_FALCON9_LANDING_CONVEX_PARAMS };
let paramsDirty = false;

const kernel = new RocketKernel();
let activeAscentCtrl: GravityTurnController | null = null;
let ascentDone = false;
let ascentPoints: THREE.Vector3[] = [];
let lastAscentView = kernel.reset(
  falcon9,
  {
    id: 'INIT',
    title: 'Init',
    initial: { latDeg: 28.608389, lonDeg: -80.604333, altM: 0, azimuthDeg: 90, pitchDeg: 90 },
    flags: { ...DEFAULT_N1_FLAGS, transonicDragBump: true },
    propulsionMode: 'steady_only',
    dtInternalS: 0.02,
    prngSeed: 2026,
  },
  new GravityTurnController({ kp: ascentParams.kp, kd: ascentParams.kd }),
  propSpec,
);
let ascentMaxQPa = 0;

let fullResult: FullReturnResult | null = null;
let fullPlayIdx = 0;

let hoverResult: LandingBurnResult | null = null;
let hoverPlayIdx = 0;

const inTimeline = el<HTMLInputElement>('in-timeline');

// Accessibilité : chaque libellé de réglage est relié à son curseur (clic sur le libellé, lecteurs d'écran).
document.querySelectorAll<HTMLElement>('.control-group').forEach((g) => {
  const label = g.querySelector<HTMLLabelElement>('label');
  const input = g.querySelector<HTMLInputElement | HTMLSelectElement>('input, select');
  if (label && input?.id && !label.htmlFor) label.htmlFor = input.id;
});
const btnPlayPause = el<HTMLButtonElement>('btn-play-pause');

/** Libellé affiché d'une issue d'atterrissage (la valeur code reste en français). */
function outcomeLabel(outcome: string, upper = true): string {
  const map: Record<string, readonly [string, string]> = {
    pose: ['posé', 'landed'],
    ecrase: ['écrasé', 'crashed'],
    retombe: ['retombé', 'fell back'],
    hors_barge: ['hors barge', 'off barge'],
    bascule: ['basculé', 'tipped over'],
    panne_ergols: ["panne d'ergols", 'out of propellant'],
    temps: ['temps écoulé', 'timeout'],
  };
  const pair = map[outcome] ?? [outcome.replace(/_/g, ' '), outcome.replace(/_/g, ' ')];
  const shown = tr(pair[0], pair[1]);
  return upper ? shown.toLocaleUpperCase(tr('fr-FR', 'en-US')) : shown;
}

function showToast(msg: string): void {
  const t = el('artifact-toast');
  t.innerHTML = msg;
  t.style.display = 'block';
  window.setTimeout(() => {
    t.style.display = 'none';
  }, 5500);
}

function updatePlayButton(): void {
  btnPlayPause.textContent = playing ? tr('⏸ Pause', '⏸ Pause') : tr('▶ Lecture', '▶ Play');
  if (RO && playing) roClearEnded();
}

// --- Mode lecture seule : messages vers / depuis l'app mobile (même origine uniquement) ---
type RoState = 'ready' | 'ended' | 'unsupported' | 'idle' | 'active';
let roEndedSent = false;

function roPost(state: RoState, extra: Record<string, unknown> = {}): void {
  if (!RO || window.parent === window) return;
  try {
    window.parent.postMessage({ type: 'pf-cockpit', state, mode, study: RO_STUDY, ...extra }, window.location.origin);
  } catch {
    /* parent inaccessible : ignoré */
  }
}

function roClearEnded(): void {
  if (!RO) return;
  roEndedSent = false;
  el('ro-end').hidden = true;
}

/** Fin de simulation : pastille de résultat + message 'ended' (une seule fois par exécution). */
function roNotifyEnded(): void {
  if (!RO || roEndedSent) return;
  roEndedSent = true;
  const chip = el('ro-end');
  chip.textContent = `${tr('FIN', 'END')} · ${el('outcome-badge').textContent ?? ''}`;
  chip.hidden = false;
  roPost('ended', { outcome: el('outcome-badge').textContent ?? '' });
}

function updateDirtyBadge(): void {
  const b = el('dirty-badge');
  b.className = `badge ${paramsDirty ? 'warn' : 'ok'}`;
  b.textContent = paramsDirty ? tr('MODIFIÉ LIVE', 'MODIFIED LIVE') : tr('CHARGÉ', 'LOADED');
}

function renderPhaseRibbon(phases: readonly string[], current: string): void {
  const idxCur = phases.indexOf(current);
  el('hud-phases').innerHTML = phases
    .map((p, i) => {
      const cls = i === idxCur ? 'active' : i < idxCur ? 'done' : '';
      return `<span class="phase-pill ${cls}">${p}</span>`;
    })
    .join('');
}

function updateAttitudeSvg(thetaRad: number, gimbalRad: number): void {
  const deg = thetaRad * RAD_TO_DEG;
  const gDeg = gimbalRad * RAD_TO_DEG * 3.0;
  el('hud-att-needle').setAttribute('transform', `rotate(${deg.toFixed(2)})`);
  const gx = Math.sin((gDeg * Math.PI) / 180) * 14;
  const gy = 24 + Math.cos((gDeg * Math.PI) / 180) * 14;
  el('hud-att-tvc').setAttribute('x2', gx.toFixed(1));
  el('hud-att-tvc').setAttribute('y2', gy.toFixed(1));
}

function updateAscentMarginsReadout(): void {
  const rocket17 = new CoupledFlexibleRocket(baseFlexMaxQ, {
    distributedAeroFlex: ascentParams.distributedAeroFlex,
  });
  // Ramène kp/kd Falcon 9 vers l'échelle micro-lanceur 17 états (ratio autorité 3,75) pour les marges aéroélastiques
  const m = evaluateExactMargins17(
    rocket17,
    ema17,
    {
      kp: ascentParams.kp / SWEEP_TO_F9_KP_SCALE,
      kd: ascentParams.kd / SWEEP_TO_F9_KD_SCALE,
      notchF0Hz: ascentParams.notchF0Hz,
      notchZetaNum: ascentParams.notchZetaNum,
      notchZetaDen: ascentParams.notchZetaDen,
    },
    ascentParams.useNotch,
  );
  const ok = m.stable && m.lfgmDb >= 6 && m.hfgmDb >= 6 && m.phaseMarginDeg >= 30 && m.delayMarginMs >= 100;
  const b = el('ascent-margin-badge');
  b.className = `badge ${!m.stable ? 'err' : ok ? 'ok' : 'warn'}`;
  b.textContent = !m.stable ? tr('INSTABLE', 'UNSTABLE') : ok ? tr('4 MARGES OK', '4 MARGINS OK') : tr('HORS GABARIT', 'OUT OF TEMPLATE');
  el('mk-lfgm').textContent = `${m.lfgmDb.toFixed(1)} dB`;
  el('mk-hfgm').textContent = `${m.hfgmDb.toFixed(1)} dB`;
  el('mk-pm').textContent = `${m.phaseMarginDeg.toFixed(0)}°`;
  el('mk-dm').textContent = `${m.delayMarginMs.toFixed(0)} ms`;
}

function syncRegulatorInputsFromState(): void {
  // Ascension
  el<HTMLInputElement>('in-asc-kp').value = String(ascentParams.kp);
  el<HTMLInputElement>('in-asc-kd').value = String(ascentParams.kd);
  el<HTMLInputElement>('in-asc-kick').value = String(ascentParams.kickDeg);
  el<HTMLInputElement>('in-asc-thr').value = String(Math.round(ascentParams.throttleMin * 100));
  el<HTMLInputElement>('in-asc-f0').value = String(ascentParams.notchF0Hz);
  el<HTMLInputElement>('in-asc-notch').checked = ascentParams.useNotch;
  el<HTMLInputElement>('in-asc-d1').checked = ascentParams.distributedAeroFlex;
  el('val-asc-kp').textContent = ascentParams.kp.toFixed(2);
  el('val-asc-kd').textContent = ascentParams.kd.toFixed(2);
  el('val-asc-kick').textContent = ascentParams.kickDeg.toFixed(1);
  el('val-asc-thr').textContent = String(Math.round(ascentParams.throttleMin * 100));
  el('val-asc-f0').textContent = ascentParams.notchF0Hz.toFixed(2);

  // Atterrissage
  el<HTMLSelectElement>('in-land-law').value = landingParams.guidanceLaw;
  el<HTMLInputElement>('in-land-corr').value = String(landingParams.corridorFrac);
  el<HTMLInputElement>('in-land-tilt').value = String(landingParams.maxTiltDeg);
  el<HTMLInputElement>('in-land-gate').value = String(landingParams.gateAltM);
  el<HTMLInputElement>('in-land-lead').value = String(landingParams.lateralLeadS);
  el<HTMLInputElement>('in-land-wlat').value = String(landingParams.wLat);
  el('val-land-corr').textContent = landingParams.corridorFrac.toFixed(2);
  el('val-land-tilt').textContent = String(landingParams.maxTiltDeg);
  el('val-land-gate').textContent = String(landingParams.gateAltM);
  el('val-land-lead').textContent = landingParams.lateralLeadS.toFixed(1);
  el('val-land-wlat').textContent = landingParams.wLat.toFixed(2);
  el('land-law-badge').textContent =
    landingParams.guidanceLaw === 'convex-free-tf'
      ? tr('CONVEXE t_f*', 'CONVEX t_f*')
      : landingParams.guidanceLaw === 'closed-form-spring'
        ? tr('FORME FERMÉE', 'CLOSED FORM')
        : tr('VERTICAL 1D', '1D VERTICAL');

  updateAscentMarginsReadout();
}

function populateParamSetDropdown(): void {
  const domain = mode === 'ascent' ? 'ascent' : 'landing';
  const select = el<HTMLSelectElement>('in-param-set');
  const sets = allArtifacts.filter((n) => n.kind === 'param_set' && n.params?.domain === domain);
  select.innerHTML = sets
    .map((n) => `<option value="${n.id}">${n.label} [${n.id}]</option>`)
    .join('');

  const targetId = domain === 'ascent' ? activeAscentParamId : activeLandingParamId;
  if (sets.some((s) => s.id === targetId)) {
    select.value = targetId;
  } else if (sets.length > 0) {
    select.value = sets[sets.length - 1]!.id;
  }

  const activeNode = sets.find((s) => s.id === select.value);
  if (activeNode) {
    const parents = activeNode.parentIds.length > 0 ? activeNode.parentIds.join(', ') : tr('racine', 'root');
    el('param-lineage').innerHTML =
      `${tr('Parent :', 'Parent:')} <code class="mono">${parents}</code> · ` +
      `<a href="../tracabilite/index.html?focus=${encodeURIComponent(activeNode.id)}">${tr('Voir dans le graphe →', 'View in graph →')}</a>`;
  } else {
    el('param-lineage').textContent = tr('Aucun jeu sauvegardé pour ce domaine.', 'No saved set for this domain.');
  }
}

function loadParamSetById(id: string): void {
  const node = allArtifacts.find((n) => n.id === id && n.kind === 'param_set');
  if (!node || !node.params) return;
  if (node.params.domain === 'ascent') {
    activeAscentParamId = node.id;
    ascentParams = { ...node.params };
    if (activeAscentCtrl) {
      activeAscentCtrl.updateOptions({
        kp: ascentParams.kp,
        kd: ascentParams.kd,
        betaMaxDeg: ascentParams.betaMaxDeg,
        tKickS: ascentParams.tKickS,
        kickDeg: ascentParams.kickDeg,
        throttleMin: ascentParams.throttleMin,
      });
    }
  } else {
    activeLandingParamId = node.id;
    landingParams = { ...node.params };
  }
  paramsDirty = false;
  updateDirtyBadge();
  syncRegulatorInputsFromState();
  populateParamSetDropdown();
}

function resetVisualState(): void {
  ascentDone = false;
  rocketGroup.position.set(0, 20.2, 0);
  rocketGroup.rotation.set(0, 0, 0);
  nozzlePivot.rotation.set(0, 0, 0);
  cockpitCombustionFx.resetParticles();
  lastCockpitCombustion = {
    ...lastCockpitCombustion,
    firing: false,
    throttle: 0,
    rcsLeft: 0,
    rcsRight: 0,
    mach: 0,
    heatFluxKWm2: 0,
  };
  cockpitCombustionFx.update({ ...lastCockpitCombustion, animateParticles: false });
  setLegsDeployment(0);
}

function startAscent(autoPlay = true): void {
  roClearEnded();
  resetVisualState();
  upperStack.visible = true;
  gridFinsGroup.visible = false;
  launchTower.visible = true;
  barge.visible = false;
  el('cmp-panel').style.display = 'none';
  el('hud-gates').style.display = 'none';

  activeAscentCtrl = new GravityTurnController({
    kp: ascentParams.kp,
    kd: ascentParams.kd,
    ki: ascentParams.ki ?? 0,
    authorityGainScheduling: ascentParams.authorityGainScheduling !== false,
    airRelativeGuidance: ascentParams.airRelativeGuidance,
    useNotch: ascentParams.useNotch,
    notchF0Hz: ascentParams.notchF0Hz,
    notchZetaNum: ascentParams.notchZetaNum,
    notchZetaDen: ascentParams.notchZetaDen,
    betaMaxDeg: ascentParams.betaMaxDeg,
    tKickS: ascentParams.tKickS,
    kickDeg: ascentParams.kickDeg,
    kickDurationS: ascentParams.kickDurationS,
    azimuthDeg: 90.0,
    qBucketStartPa: ascentParams.qBucketStartPa,
    qLimitPa: ascentParams.qLimitPa,
    throttleMin: ascentParams.throttleMin,
    tBucketEndS: ascentParams.tBucketEndS,
  });
  const scenario: ScenarioSpec = {
    id: 'FALCON9_COCKPIT_ASCENT',
    title: 'Ascension 6-DOF Falcon 9 (T+0 lâcher pinces)',
    initial: { latDeg: 28.608389, lonDeg: -80.604333, altM: 0.0, azimuthDeg: 90.0, pitchDeg: 90.0 },
    flags: { ...DEFAULT_N1_FLAGS, transonicDragBump: true, cgCpMigration: true },
    propulsionMode: 'steady_only',
    dtInternalS: 0.02,
    prngSeed: 2026,
  };
  lastAscentView = kernel.reset(falcon9, scenario, activeAscentCtrl, propSpec);
  ascentMaxQPa = 0;
  ascentPoints = [new THREE.Vector3(0, 18, 0)];
  ascentEarthPoints = [new THREE.Vector3(0, 0, 0)];
  setTrajectoryPoints(ascentPoints);
  playing = autoPlay;
  updatePlayButton();
  inTimeline.max = '162';
  inTimeline.value = '0';

  const badge = el('outcome-badge');
  badge.className = 'badge';
  badge.textContent = autoPlay ? tr('LANCEMENT 6-DOF EN COURS', '6-DOF LAUNCH IN PROGRESS') : tr('PRÊT (T+0)', 'READY (T+0)');
  renderAscentFrame(lastAscentView);
}

function runFullReturn(autoPlay = true): void {
  roClearEnded();
  resetVisualState();
  upperStack.visible = false;
  gridFinsGroup.visible = true;
  launchTower.visible = false;
  barge.visible = true;
  el('cmp-panel').style.display = 'none';
  el('hud-gates').style.display = 'grid';

  const windHorizontalMS = Number(el<HTMLInputElement>('in-wind').value);
  el('val-wind').textContent = String(windHorizontalMS);
  const law = createLandingGuidanceFromParams(landingParams);

  fullResult = simulateFullReturn(
    retSpec,
    law,
    { windHorizontalMS, recordFullTrace: true, traceStride: 18 },
    nominalFullRef,
  );
  fullPlayIdx = 0;
  playing = autoPlay;
  updatePlayButton();

  const trLen = Math.max((fullResult.fullTrace?.length ?? 1) - 1, 1);
  inTimeline.max = String(trLen);
  inTimeline.value = '0';

  const badge = el('outcome-badge');
  badge.className = `badge ${fullResult.outcome === 'pose' ? 'ok' : 'err'}`;
  badge.textContent = `${tr('RETOUR', 'RETURN')} ${outcomeLabel(fullResult.outcome)} | x=${fullResult.xContactM.toFixed(1)}m vz=${fullResult.vContactMS.toFixed(2)}m/s`;

  const sBargeM = fullResult.sBargeM;
  fullEarthPoints = (fullResult.fullTrace ?? []).map(
    (p) => new THREE.Vector3(sBargeM + p.xRelM, Math.max(0, p.zM), 0),
  );
  const pts = (fullResult.fullTrace ?? []).map((p) => {
    const sx = p.zM > 3500 ? p.xRelM * 0.004 : p.xRelM * 0.15;
    const sy = p.zM > 3500 ? 500 + (p.zM - 3500) * 0.015 : (p.zM / 3500) * 500;
    return new THREE.Vector3(sx, sy + 2.2, 0);
  });
  setTrajectoryPoints(pts);
  if (fullResult.fullTrace && fullResult.fullTrace.length > 0) {
    renderFullReturnFrame(0);
  }
}

function runHoverslam(autoPlay = true): void {
  roClearEnded();
  resetVisualState();
  upperStack.visible = false;
  gridFinsGroup.visible = true;
  launchTower.visible = false;
  barge.visible = true;
  el('hud-gates').style.display = 'grid';

  const x0M = Number(el<HTMLInputElement>('in-x0').value);
  const windHorizontalMS = Number(el<HTMLInputElement>('in-wind').value);
  const massErrorFrac = Number(el<HTMLInputElement>('in-merr').value) / 100.0;
  el('val-x0').textContent = String(x0M);
  el('val-wind').textContent = String(windHorizontalMS);
  el('val-merr').textContent = String(Math.round(massErrorFrac * 100));

  const law = createLandingGuidanceFromParams(landingParams);
  hoverResult = simulateLandingBurn(retSpec, law, {
    x0M,
    windHorizontalMS,
    massErrorFrac,
    recordTrace: true,
    traceStride: 4,
  });
  hoverPlayIdx = 0;
  playing = autoPlay;
  updatePlayButton();

  const trLen = Math.max((hoverResult.trace?.length ?? 1) - 1, 1);
  inTimeline.max = String(trLen);
  inTimeline.value = '0';

  const badge = el('outcome-badge');
  badge.className = `badge ${hoverResult.outcome === 'pose' ? 'ok' : 'err'}`;
  badge.textContent = `${outcomeLabel(hoverResult.outcome)} | x=${hoverResult.xContactM.toFixed(1)}m vz=${hoverResult.vContactMS.toFixed(2)}m/s`;

  hoverEarthPoints = (hoverResult.trace ?? []).map(
    (p) => new THREE.Vector3(582_000 + p.xM, Math.max(0, p.zM), 0),
  );
  const pts = (hoverResult.trace ?? []).map((p) => new THREE.Vector3(p.xM, p.zM + 2.2, 0));
  setTrajectoryPoints(pts);
  if (hoverResult.trace && hoverResult.trace.length > 0) {
    renderHoverslamFrame(0);
  }
}

/** Libellés des 4 portes de contact lus dans la spécification (évite des seuils recopiés à la main dans le HTML). */
function labelGateLeds(): void {
  const lim = retSpec.landingLimits;
  const n = (v: number) => (Number.isInteger(v) ? String(v) : v.toFixed(1));
  el('gate-x').textContent = `|X|≤${n(lim.bargeHalfWidthM)} m`;
  el('gate-vz').textContent = `|VZ|≤${n(lim.vContactMaxMS)}`;
  el('gate-vx').textContent = `|VX|≤${n(lim.vLatMaxMS)}`;
  el('gate-th').textContent = `|θ|≤${n(lim.tiltContactMaxDeg)}°`;
  el('gate-x').title = tr('Écart latéral au centre de la barge [m]', 'Lateral offset from the barge centre [m]');
  el('gate-vz').title = tr('Vitesse verticale de contact [m/s]', 'Vertical touchdown speed [m/s]');
  el('gate-vx').title = tr('Vitesse latérale de contact [m/s]', 'Lateral touchdown speed [m/s]');
  el('gate-th').title = tr('Inclinaison au contact', 'Tilt at touchdown');
}
labelGateLeds();

function updateGateLeds(xM: number, vzMS: number, vxMS: number, tiltDeg: number): void {
  const lim = retSpec.landingLimits;
  el('gate-x').className = `gate-led ${Math.abs(xM) <= lim.bargeHalfWidthM ? 'ok' : 'err'}`;
  el('gate-vz').className = `gate-led ${Math.abs(vzMS) <= lim.vContactMaxMS ? 'ok' : 'err'}`;
  el('gate-vx').className = `gate-led ${Math.abs(vxMS) <= lim.vLatMaxMS ? 'ok' : 'err'}`;
  el('gate-th').className = `gate-led ${Math.abs(tiltDeg) <= lim.tiltContactMaxDeg ? 'ok' : 'err'}`;
}

function renderAscentFrame(view: typeof lastAscentView): void {
  const alt = Math.max(0.0, view.diag[DIAG_INDEX.ALT_M]!);
  const vAir = view.diag[DIAG_INDEX.V_AIR_M_S]!;
  const mach = view.diag[DIAG_INDEX.MACH]!;
  const qDyn = view.diag[DIAG_INDEX.Q_DYN_PA]!;
  if (qDyn > ascentMaxQPa) ascentMaxQPa = qDyn;
  const pAmb = view.diag[DIAG_INDEX.P_AMB_PA]!;
  const alphaDeg = view.diag[DIAG_INDEX.ALPHA_RAD]! * RAD_TO_DEG;
  const qAlpha = view.diag[DIAG_INDEX.Q_ALPHA_PA_DEG]! / 1000.0;
  const thrust = view.diag[DIAG_INDEX.THRUST_N]!;
  const mdot = view.diag[DIAG_INDEX.MDOT_KG_S]!;
  const betaDeg = view.diag[DIAG_INDEX.BETA_PITCH_RAD]! * RAD_TO_DEG;
  const loadG = view.diag[DIAG_INDEX.LOAD_FACTOR_G]!;
  const twr = view.diag[DIAG_INDEX.TWR]!;
  const downrangeKm = view.diag[DIAG_INDEX.DOWNRANGE_M]! / 1000.0;
  const latDeg = view.diag[DIAG_INDEX.LAT_DEG]!;
  const lonDeg = view.diag[DIAG_INDEX.LON_DEG]!;
  const mass = view.state[STATE_INDEX.MASS]!;
  const omegaYDegS = view.state[STATE_INDEX.OMEGA_Y]! * RAD_TO_DEG;
  const vE = view.diag[DIAG_INDEX.V_NED_E]!;
  const vD = view.diag[DIAG_INDEX.V_NED_D]!;
  const downrangeM = Math.max(0.0, view.diag[DIAG_INDEX.DOWNRANGE_M]!);
  const thetaDeg = view.diag[DIAG_INDEX.THETA_DEG]!;
  const pitchFromVert = Number.isFinite(thetaDeg) ? ((90.0 - thetaDeg) * Math.PI) / 180.0 : 0.0;

  const visX = downrangeM * 0.06;
  const visY = alt * 0.06 + 18.0;
  rocketGroup.position.set(visX, visY, 0);
  rocketGroup.rotation.set(0, 0, -pitchFromVert);
  nozzlePivot.rotation.set(0, 0, -view.diag[DIAG_INDEX.BETA_PITCH_RAD]! * 2.0);
  const thrFrac = thrust / propSpec.steadyState.thrustVacSsN;
  const isFiringAsc = thrFrac > 0.05;
  lastCockpitCombustion = {
    dtS: 0.016,
    firing: isFiringAsc,
    throttle: thrFrac,
    nEngines: 9,
    pAmbPa: pAmb,
    altM: alt,
    mach,
    qDynPa: qDyn,
    heatFluxKWm2: 0,
    isLanding: false,
    groundOriginX: visX,
    groundOriginZ: 0,
    rcsLeft: 0,
    rcsRight: 0,
    rcsFront: 0,
    rcsBack: 0,
  };
  cockpitCombustionFx.update({ ...lastCockpitCombustion, animateParticles: playing });
  setLegsDeployment(0);

  cockpitCurrentAltM = alt;
  cockpitScaleGuides.visible = false;
  if (cockpitViewCtrl.getScaleMode() === 'trajectory') {
    const span = Math.hypot(visX, visY);
    cockpitCamTarget.set(0.5 * visX, Math.max(20, 0.5 * visY), 0);
    cockpitCamDist = Math.max(220, span * 1.45);
  } else {
    cockpitCamTarget.set(visX, visY + 14, 0);
    cockpitCamDist = 155;
  }
  cockpitEarthSample = {
    eastM: downrangeM,
    northM: 0,
    altM: alt,
    pitchRad: pitchFromVert,
    firing: isFiringAsc,
    showBarge: false,
    traceWorldPts: ascentEarthPoints,
  };
  cockpitEarthView.update(cockpitEarthSample, cockpitViewCtrl.getEarthCameraDistance());
  updateAtmosphereBackdrop(alt);

  const curPhase = view.t >= 162.0 ? 'MECO' : alt < 1000 ? 'LIFTOFF' : qDyn > 22000 ? 'MAX-Q' : 'ASCENT';
  renderPhaseRibbon(['LIFTOFF', 'MAX-Q', 'ASCENT', 'MECO'], curPhase);

  const propTotal = falcon9.mass.m0Kg - falcon9.mass.mDryKg;
  const propPct = Math.max(0, Math.min(100, ((mass - falcon9.mass.mDryKg) / propTotal) * 100));

  el('hud-clock').textContent = `T+${view.t.toFixed(1).padStart(5, '0')} s`;
  el('hud-alt').textContent = alt >= 1000 ? `${(alt / 1000).toFixed(2)} km` : `${alt.toFixed(0)} m`;
  el('hud-dr').textContent = `${downrangeKm.toFixed(1)} km`;
  el('hud-vair').textContent = `${vAir.toFixed(0)} m/s`;
  el('hud-vzvx').textContent = `${(-vD).toFixed(0)} / ${vE.toFixed(0)} m/s`;
  el('hud-machq').textContent = `M ${mach.toFixed(2)} · ${(qDyn / 1000).toFixed(1)} kPa`;
  el('hud-qalpha').textContent = `${alphaDeg.toFixed(2)}° · ${qAlpha.toFixed(1)} kPa·°`;
  el('hud-extra1-k').textContent = 'P_AMB';
  el('hud-extra1-v').textContent = `${(pAmb / 1000).toFixed(2)} kPa`;
  el('hud-extra2-k').textContent = tr('POS GEO', 'GEO POS');
  el('hud-extra2-v').textContent = `${latDeg.toFixed(2)}°N ${Math.abs(lonDeg).toFixed(2)}°W`;

  el('hud-eng').textContent = '9× MERLIN 1D';
  el('hud-thrust').textContent = `${(thrust / 1000).toFixed(0)} kN · ${twr.toFixed(2)}`;
  el('hud-thr-bar').style.width = `${Math.min(100, thrFrac * 100).toFixed(0)}%`;
  el('hud-ng').textContent = `${loadG.toFixed(2)} g`;
  el('hud-prop').textContent = `${propPct.toFixed(0)}% · ${(mass / 1000).toFixed(1)} t`;
  el('hud-fuel-bar').style.width = `${propPct.toFixed(0)}%`;
  el('hud-pitch').textContent = `${(pitchFromVert * RAD_TO_DEG).toFixed(1)}° · ${omegaYDegS.toFixed(1)}°/s`;
  el('hud-tvc').textContent = `${betaDeg.toFixed(2)}°`;
  el('hud-tvc-dot').style.left = `${50 + (betaDeg / 6.0) * 45}%`;
  el('hud-gnc-k').textContent = 'MDOT / PD';
  el('hud-gnc-v').textContent = `${mdot.toFixed(0)} kg/s · ${ascentParams.kp.toFixed(1)}/${ascentParams.kd.toFixed(1)}`;
  el('hud-time-pct').textContent = `${view.t.toFixed(1)} s`;
  inTimeline.value = String(Math.round(view.t));
  updateAttitudeSvg(pitchFromVert, view.diag[DIAG_INDEX.BETA_PITCH_RAD]!);
}

function renderFullReturnFrame(idx: number): void {
  // Variable locale nommée `trace` : `tr` doit rester la fonction de traduction (sinon « tr is not a function »).
  const trace = fullResult?.fullTrace;
  if (!trace || trace.length === 0) return;
  const pt = trace[Math.max(0, Math.min(idx, trace.length - 1))]!;

  const inLandingZoom = pt.zM <= 3500;
  const visX = inLandingZoom ? pt.xRelM * 0.15 : pt.xRelM * 0.004;
  const visY = inLandingZoom ? (pt.zM / 3500) * 500 + 20.2 : 500 + (pt.zM - 3500) * 0.015 + 20.2;

  rocketGroup.position.set(visX, visY, 0);
  rocketGroup.rotation.set(0, 0, -pt.thetaLocalRad);
  nozzlePivot.rotation.set(0, 0, -pt.gimbalRad);
  const isFiringFull = pt.throttle > 0.01 && pt.nEngines > 0;
  lastCockpitCombustion = {
    dtS: 0.016,
    firing: isFiringFull,
    throttle: pt.throttle,
    nEngines: pt.nEngines,
    pAmbPa: 101_325 * Math.exp(-Math.max(0, pt.zM) / 7400),
    altM: Math.max(0, pt.zM),
    mach: pt.mach,
    qDynPa: pt.qDynPa,
    heatFluxKWm2: pt.heatFluxKWm2,
    isLanding: true,
    groundOriginX: visX,
    groundOriginZ: 0,
    rcsLeft: pt.rcsSign > 0 ? 1 : 0,
    rcsRight: pt.rcsSign < 0 ? 1 : 0,
    rcsFront: 0,
    rcsBack: 0,
  };
  cockpitCombustionFx.update({ ...lastCockpitCombustion, animateParticles: playing });
  setLegsDeployment(pt.zM < 250 ? 1.0 - pt.zM / 250 : 0.0);

  cockpitCurrentAltM = Math.max(0, pt.zM);
  cockpitScaleGuides.visible = false;
  if (cockpitViewCtrl.getScaleMode() === 'trajectory') {
    const span = Math.hypot(visX, visY);
    cockpitCamTarget.set(0.5 * visX, Math.max(20, 0.5 * visY), 0);
    cockpitCamDist = Math.max(260, span * 1.45);
  } else {
    const camDist = inLandingZoom ? Math.max(65, Math.min(260, visY * 0.45 + 65)) : 120;
    cockpitCamTarget.set(visX, visY, 0);
    cockpitCamDist = camDist;
  }
  const sBargeM = fullResult?.sBargeM ?? 582_000;
  cockpitEarthSample = {
    eastM: sBargeM + pt.xRelM,
    northM: 0,
    altM: Math.max(0, pt.zM),
    pitchRad: pt.thetaLocalRad,
    firing: isFiringFull,
    showBarge: true,
    bargeEastM: sBargeM,
    traceWorldPts: fullEarthPoints,
  };
  cockpitEarthView.update(cockpitEarthSample, cockpitViewCtrl.getEarthCameraDistance());
  updateAtmosphereBackdrop(pt.zM);

  renderPhaseRibbon(
    ['MECO_SEP', 'FLIP', 'COAST', 'ENTRY_BURN', 'AERO_DESCENT', 'LANDING_BURN', 'TOUCHDOWN'],
    pt.phase === 'CUTOFF' ? 'TOUCHDOWN' : pt.phase,
  );

  const tiltDeg = pt.thetaLocalRad * RAD_TO_DEG;
  const betaDeg = pt.gimbalRad * RAD_TO_DEG;
  const speed = Math.hypot(pt.vdMS, pt.vrMS);

  el('hud-clock').textContent = `T+${pt.t.toFixed(1).padStart(5, '0')} s`;
  el('hud-alt').textContent = pt.zM >= 2000 ? `${(pt.zM / 1000).toFixed(2)} km` : `${pt.zM.toFixed(0)} m`;
  el('hud-dr').textContent = Math.abs(pt.xRelM) >= 2000 ? `x = ${(pt.xRelM / 1000).toFixed(1)} km` : `x = ${pt.xRelM.toFixed(1)} m`;
  el('hud-vair').textContent = `${speed.toFixed(0)} m/s`;
  el('hud-vzvx').textContent = `${pt.vrMS.toFixed(1)} / ${pt.vdMS.toFixed(1)} m/s`;
  el('hud-machq').textContent = `M ${pt.mach.toFixed(2)} · ${(pt.qDynPa / 1000).toFixed(1)} kPa`;
  el('hud-qalpha').textContent = `FLUX ${pt.heatFluxKWm2.toFixed(0)} kW/m²`;
  el('hud-extra1-k').textContent = 'GRID FINS';
  el('hud-extra1-v').textContent = `${(pt.gridFinEff * 100).toFixed(0)}% eff · RCS ${pt.rcsSign !== 0 ? 'ON' : 'OFF'}`;
  el('hud-extra2-k').textContent = 'T-GO / K_MASS';
  const tGoTxt = pt.vrMS < -1.0 && pt.tGoEstS < 600 ? `${pt.tGoEstS.toFixed(1)} s` : '---';
  el('hud-extra2-v').textContent = `${tGoTxt} · ×${pt.kMass.toFixed(2)}`;

  el('hud-eng').textContent = `${pt.nEngines}× MERLIN · ${pt.zM < 250 ? tr('JAMBES', 'LEGS') : tr('VOL', 'FLIGHT')}`;
  el('hud-thrust').textContent = `${(pt.thrustN / 1000).toFixed(0)} kN · ${pt.twr.toFixed(2)}`;
  el('hud-thr-bar').style.width = `${Math.min(100, pt.throttle * 100).toFixed(0)}%`;
  el('hud-ng').textContent = `${pt.loadFactorG.toFixed(2)} g`;
  el('hud-prop').textContent = `${pt.propRemainingPct.toFixed(0)}% · ${(pt.massKg / 1000).toFixed(1)} t`;
  el('hud-fuel-bar').style.width = `${Math.max(0, Math.min(100, pt.propRemainingPct)).toFixed(0)}%`;
  el('hud-pitch').textContent = `${tiltDeg.toFixed(1)}° · ${(pt.omegaRadS * RAD_TO_DEG).toFixed(1)}°/s`;
  el('hud-tvc').textContent = `${betaDeg.toFixed(2)}°`;
  el('hud-tvc-dot').style.left = `${50 + (betaDeg / 5.0) * 45}%`;
  el('hud-gnc-k').textContent = tr('GUIDAGE', 'GUIDANCE');
  el('hud-gnc-v').textContent = landingParams.guidanceLaw;
  el('hud-time-pct').textContent = `${pt.t.toFixed(1)} s`;
  inTimeline.value = String(idx);
  updateGateLeds(pt.xRelM, pt.vrMS, pt.vdMS, tiltDeg);
  updateAttitudeSvg(pt.thetaLocalRad, pt.gimbalRad);
}

function renderHoverslamFrame(idx: number): void {
  const trace = hoverResult?.trace;
  if (!trace || trace.length === 0) return;
  const pt = trace[Math.max(0, Math.min(idx, trace.length - 1))]!;

  rocketGroup.position.set(pt.xM, pt.zM + 20.2, 0);
  rocketGroup.rotation.set(0, 0, -pt.thetaRad);
  nozzlePivot.rotation.set(0, 0, -pt.gimbalRad);
  const isFiringHover = pt.throttle > 0.01;
  lastCockpitCombustion = {
    dtS: 0.016,
    firing: isFiringHover,
    throttle: pt.throttle,
    nEngines: 1,
    pAmbPa: 101_325 * Math.exp(-Math.max(0, pt.zM) / 7400),
    altM: Math.max(0, pt.zM),
    mach: pt.mach,
    qDynPa: pt.qDynPa,
    heatFluxKWm2: 0,
    isLanding: true,
    groundOriginX: pt.xM,
    groundOriginZ: 0,
    rcsLeft: 0,
    rcsRight: 0,
    rcsFront: 0,
    rcsBack: 0,
  };
  cockpitCombustionFx.update({ ...lastCockpitCombustion, animateParticles: playing });
  setLegsDeployment(pt.zM < 250 ? 1.0 - pt.zM / 250 : 0.0);

  cockpitCurrentAltM = Math.max(0, pt.zM);
  cockpitScaleGuides.visible = true;
  if (cockpitViewCtrl.getScaleMode() === 'trajectory') {
    const span = Math.hypot(pt.xM, pt.zM);
    cockpitCamTarget.set(0.5 * pt.xM, Math.max(18, 0.5 * pt.zM + 10), 0);
    cockpitCamDist = Math.max(220, span * 1.45);
  } else {
    const dist = Math.max(65, Math.min(480, pt.zM * 0.45 + 75));
    cockpitCamTarget.set(pt.xM * 0.85, Math.max(18, pt.zM * 0.8 + 18), 0);
    cockpitCamDist = dist;
  }
  cockpitEarthSample = {
    eastM: 582_000 + pt.xM,
    northM: 0,
    altM: Math.max(0, pt.zM),
    pitchRad: pt.thetaRad,
    firing: isFiringHover,
    showBarge: true,
    bargeEastM: 582_000,
    traceWorldPts: hoverEarthPoints,
  };
  cockpitEarthView.update(cockpitEarthSample, cockpitViewCtrl.getEarthCameraDistance());
  updateAtmosphereBackdrop(pt.zM);

  const curPhase = pt.zM <= 0.05 ? 'TOUCHDOWN' : pt.throttle > 0.01 ? 'LANDING_BURN' : 'AERO_DESCENT';
  renderPhaseRibbon(['AERO_DESCENT', 'LANDING_BURN', 'TOUCHDOWN'], curPhase);

  const tiltDeg = pt.thetaRad * RAD_TO_DEG;
  const betaDeg = pt.gimbalRad * RAD_TO_DEG;
  const speed = Math.hypot(pt.vxMS, pt.vzMS);

  el('hud-clock').textContent = `T+${pt.t.toFixed(1).padStart(5, '0')} s`;
  el('hud-alt').textContent = `${pt.zM.toFixed(0)} m`;
  el('hud-dr').textContent = `x = ${pt.xM.toFixed(1)} m`;
  el('hud-vair').textContent = `${speed.toFixed(1)} m/s`;
  el('hud-vzvx').textContent = `${pt.vzMS.toFixed(1)} / ${pt.vxMS.toFixed(1)} m/s`;
  el('hud-machq').textContent = `M ${pt.mach.toFixed(2)} · ${(pt.qDynPa / 1000).toFixed(1)} kPa`;
  el('hud-qalpha').textContent = `T-GO ${pt.tGoEstS.toFixed(1)} s`;
  el('hud-extra1-k').textContent = 'K_MASS EST';
  el('hud-extra1-v').textContent = `×${pt.kMass.toFixed(3)}`;
  el('hud-extra2-k').textContent = tr('JAMBES', 'LEGS');
  el('hud-extra2-v').textContent = pt.zM < 250 ? tr('DÉPLOYÉES', 'DEPLOYED') : tr('REPLIÉES', 'STOWED');

  el('hud-eng').textContent = pt.throttle > 0.01 ? '1× MERLIN ON' : tr('MOTEUR OFF', 'ENGINE OFF');
  el('hud-thrust').textContent = `${(pt.thrustN / 1000).toFixed(0)} kN · ${pt.twr.toFixed(2)}`;
  el('hud-thr-bar').style.width = `${Math.min(100, pt.throttle * 100).toFixed(0)}%`;
  el('hud-ng').textContent = `${pt.loadFactorG.toFixed(2)} g`;
  el('hud-prop').textContent = `${pt.propRemainingPct.toFixed(0)}% · ${(pt.massKg / 1000).toFixed(1)} t`;
  el('hud-fuel-bar').style.width = `${Math.max(0, Math.min(100, pt.propRemainingPct)).toFixed(0)}%`;
  el('hud-pitch').textContent = `${tiltDeg.toFixed(1)}° · ${(pt.omegaRadS * RAD_TO_DEG).toFixed(1)}°/s`;
  el('hud-tvc').textContent = `${betaDeg.toFixed(2)}°`;
  el('hud-tvc-dot').style.left = `${50 + (betaDeg / 5.0) * 45}%`;
  el('hud-gnc-k').textContent = tr('GUIDAGE', 'GUIDANCE');
  el('hud-gnc-v').textContent = landingParams.guidanceLaw;
  el('hud-time-pct').textContent = `${pt.t.toFixed(1)} s`;
  inTimeline.value = String(idx);
  updateGateLeds(pt.xM, pt.vzMS, pt.vxMS, tiltDeg);
  updateAttitudeSvg(pt.thetaRad, pt.gimbalRad);
}

/**
 * Rejeu des traces précalculées : avance d'un nombre de points proportionnel à la vitesse, en gardant la fraction
 * restante d'une image à l'autre (sans elle, 0,5× et 1× avançaient tous deux d'un point par image).
 */
let replayStepFrac = 0;
function takeReplaySteps(stepsPerFrame: number): number {
  const total = replayStepFrac + Math.max(0, stepsPerFrame);
  const whole = Math.floor(total);
  replayStepFrac = total - whole;
  return whole;
}

function animate(): void {
  requestAnimationFrame(animate);

  if (playing) {
    if (mode === 'ascent' && !ascentDone) {
      lastAscentView = kernel.step_frame(0.02 * playSpeed);
      const alt = Math.max(0, lastAscentView.diag[DIAG_INDEX.ALT_M]!);
      const dr = Math.max(0, lastAscentView.diag[DIAG_INDEX.DOWNRANGE_M]!);
      const thDeg = lastAscentView.diag[DIAG_INDEX.THETA_DEG]!;
      const pRad = Number.isFinite(thDeg) ? ((90.0 - thDeg) * Math.PI) / 180.0 : 0.0;
      const nozX = dr * 0.06 - Math.sin(pRad) * 18.0;
      const nozY = alt * 0.06 + 18.0 - Math.cos(pRad) * 18.0;
      ascentPoints.push(new THREE.Vector3(nozX, Math.max(0, nozY), 0));
      ascentEarthPoints.push(new THREE.Vector3(dr, alt, 0));
      setTrajectoryPoints(ascentPoints);
      renderAscentFrame(lastAscentView);
      if (lastAscentView.t >= 162.0) {
        ascentDone = true;
        playing = false;
        updatePlayButton();
        const badge = el('outcome-badge');
        badge.className = 'badge ok';
        badge.textContent = tr(`MECO ATTEINT (${(alt / 1000).toFixed(1)} km, M ${lastAscentView.diag[DIAG_INDEX.MACH]!.toFixed(1)})`, `MECO REACHED (${(alt / 1000).toFixed(1)} km, M ${lastAscentView.diag[DIAG_INDEX.MACH]!.toFixed(1)})`);
        roNotifyEnded();
      }
    } else if (mode === 'full_return' && fullResult?.fullTrace) {
      // Nom `trace` (jamais `tr`) : `tr` est la fonction de traduction importée.
      const trace = fullResult.fullTrace;
      const cur = trace[Math.min(fullPlayIdx, trace.length - 1)]!;
      const slow = cur.phase === 'FLIP' || cur.phase === 'LANDING_BURN';
      if (fullPlayIdx < trace.length - 1) {
        const inc = takeReplaySteps(slow ? playSpeed * 0.4 : playSpeed);
        if (inc > 0) {
          fullPlayIdx = Math.min(trace.length - 1, fullPlayIdx + inc);
          renderFullReturnFrame(fullPlayIdx);
        }
      } else {
        playing = false;
        updatePlayButton();
        roNotifyEnded();
      }
    } else if (mode === 'hoverslam' && hoverResult?.trace) {
      const trace = hoverResult.trace;
      if (hoverPlayIdx < trace.length - 1) {
        const inc = takeReplaySteps(playSpeed * 0.5);
        if (inc > 0) {
          hoverPlayIdx = Math.min(trace.length - 1, hoverPlayIdx + inc);
          renderHoverslamFrame(hoverPlayIdx);
        }
      } else {
        playing = false;
        updatePlayButton();
        roNotifyEnded();
      }
    }
  }

  if (!playing) {
    cockpitCombustionFx.update({ ...lastCockpitCombustion, dtS: 0.016, animateParticles: false });
  }
  if (cockpitEarthSample && (cockpitViewCtrl.getMode() === 'earth' || cockpitViewCtrl.getMode() === 'quad')) {
    cockpitEarthView.update(cockpitEarthSample, cockpitViewCtrl.getEarthCameraDistance());
  }
  cockpitViewCtrl.render(cockpitCamTarget, cockpitCamDist, cockpitCurrentAltM);
}

// ============================================================================
// 3. INTERACTIONS : MODE, PLAY/STOP/TIMELINE, RÉGULATEUR LIVE & ARTEFACTS
// ============================================================================

function applyMode(next: CockpitMode): void {
  mode = next;
  el('mode-tag').textContent = mode === 'ascent' ? tr('ASCENSION', 'ASCENT') : mode === 'full_return' ? tr('RETOUR 180°', 'RETURN 180°') : 'HOVERSLAM';
  el('scen-return-inputs').style.display = mode === 'ascent' ? 'none' : 'block';
  el('grp-x0').style.display = mode === 'hoverslam' ? 'flex' : 'none';
  el('grp-merr').style.display = mode === 'hoverslam' ? 'flex' : 'none';
  el('reg-ascent-card').style.display = mode === 'ascent' ? 'block' : 'none';
  el('reg-landing-card').style.display = mode === 'ascent' ? 'none' : 'block';
  populateParamSetDropdown();
  syncRegulatorInputsFromState();
  // La ligne de temps de l'ascension n'est qu'un indicateur : le noyau 6-DOF avance en direct et ne rembobine pas.
  inTimeline.disabled = mode === 'ascent';
  inTimeline.title = mode === 'ascent'
    ? tr('Ascension calculée en direct : la ligne de temps indique T+ mais ne permet pas de revenir en arrière (Stop pour repartir de T+0).', 'Ascent computed live: the timeline shows T+ but cannot rewind (Stop to restart from T+0).')
    : tr('Faire glisser pour parcourir la trace précalculée', 'Drag to scrub through the precomputed trace');

  if (mode === 'ascent') startAscent(true);
  else if (mode === 'full_return') runFullReturn(true);
  else runHoverslam(true);
}

el<HTMLSelectElement>('in-mode').addEventListener('change', (ev) => {
  applyMode((ev.target as HTMLSelectElement).value as CockpitMode);
});

// Play / Pause & Stop
btnPlayPause.addEventListener('click', () => {
  if (!playing) {
    if (mode === 'ascent' && ascentDone) startAscent(true);
    else if (mode === 'full_return' && fullResult?.fullTrace && fullPlayIdx >= fullResult.fullTrace.length - 1) {
      fullPlayIdx = 0;
      playing = true;
    } else if (mode === 'hoverslam' && hoverResult?.trace && hoverPlayIdx >= hoverResult.trace.length - 1) {
      hoverPlayIdx = 0;
      playing = true;
    } else {
      playing = true;
    }
  } else {
    playing = false;
  }
  updatePlayButton();
});

el('btn-stop').addEventListener('click', () => {
  if (mode === 'ascent') startAscent(false);
  else if (mode === 'full_return') runFullReturn(false);
  else runHoverslam(false);
});

inTimeline.addEventListener('input', () => {
  const val = Number(inTimeline.value);
  if (mode === 'full_return' && fullResult?.fullTrace) {
    playing = false;
    updatePlayButton();
    fullPlayIdx = val;
    renderFullReturnFrame(fullPlayIdx);
  } else if (mode === 'hoverslam' && hoverResult?.trace) {
    playing = false;
    updatePlayButton();
    hoverPlayIdx = val;
    renderHoverslamFrame(hoverPlayIdx);
  }
});

document.querySelectorAll<HTMLButtonElement>('#speed-pills button').forEach((btn) => {
  btn.addEventListener('click', () => {
    playSpeed = Number(btn.dataset.speed ?? '2');
    document.querySelectorAll('#speed-pills button').forEach((b) => b.classList.remove('active'));
    btn.classList.add('active');
  });
});

// Scénario (vent, x0, erreur masse)
['in-x0', 'in-wind', 'in-merr'].forEach((id) => {
  el(id).addEventListener('input', () => {
    if (mode === 'full_return') runFullReturn(true);
    else if (mode === 'hoverslam') runHoverslam(true);
  });
});

// Chargement d'un jeu de paramètres sauvegardé
el<HTMLSelectElement>('in-param-set').addEventListener('change', (ev) => {
  const id = (ev.target as HTMLSelectElement).value;
  loadParamSetById(id);
  if (mode === 'full_return') runFullReturn(true);
  else if (mode === 'hoverslam') runHoverslam(true);
});

// Modification LIVE du régulateur Ascension (effet immédiat sur la frame suivante de RocketKernel !)
['in-asc-kp', 'in-asc-kd', 'in-asc-kick', 'in-asc-thr', 'in-asc-f0', 'in-asc-notch', 'in-asc-d1'].forEach((id) => {
  el(id).addEventListener('input', () => {
    ascentParams = {
      ...ascentParams,
      kp: Number(el<HTMLInputElement>('in-asc-kp').value),
      kd: Number(el<HTMLInputElement>('in-asc-kd').value),
      kickDeg: Number(el<HTMLInputElement>('in-asc-kick').value),
      throttleMin: Number(el<HTMLInputElement>('in-asc-thr').value) / 100.0,
      notchF0Hz: Number(el<HTMLInputElement>('in-asc-f0').value),
      useNotch: el<HTMLInputElement>('in-asc-notch').checked,
      distributedAeroFlex: el<HTMLInputElement>('in-asc-d1').checked,
    };
    if (activeAscentCtrl) {
      activeAscentCtrl.updateOptions({
        kp: ascentParams.kp,
        kd: ascentParams.kd,
        kickDeg: ascentParams.kickDeg,
        throttleMin: ascentParams.throttleMin,
      });
    }
    paramsDirty = true;
    updateDirtyBadge();
    syncRegulatorInputsFromState();
  });
});

el('btn-replay-t0').addEventListener('click', () => startAscent(true));

// Modification LIVE du régulateur Retour / Hoverslam (recalcul instantané !)
['in-land-law', 'in-land-corr', 'in-land-tilt', 'in-land-gate', 'in-land-lead', 'in-land-wlat'].forEach((id) => {
  el(id).addEventListener('input', () => {
    landingParams = {
      ...landingParams,
      guidanceLaw: el<HTMLSelectElement>('in-land-law').value as LandingRegulatorParams['guidanceLaw'],
      corridorFrac: Number(el<HTMLInputElement>('in-land-corr').value),
      maxTiltDeg: Number(el<HTMLInputElement>('in-land-tilt').value),
      gateAltM: Number(el<HTMLInputElement>('in-land-gate').value),
      lateralLeadS: Number(el<HTMLInputElement>('in-land-lead').value),
      wLat: Number(el<HTMLInputElement>('in-land-wlat').value),
    };
    paramsDirty = true;
    updateDirtyBadge();
    syncRegulatorInputsFromState();
    if (mode === 'full_return') runFullReturn(true);
    else if (mode === 'hoverslam') runHoverslam(true);
  });
});

// Précalcul batch depuis l'interface -> crée batch_campaign + param_set tracés dans data/artifacts/
el('btn-precompute').addEventListener('click', async () => {
  if (mode === 'ascent') {
    const { batchNode, paramNode } = runPrecomputeAscentBatchArtifacts(
      baseFlexMaxQ,
      'veh-falcon9-b5',
      {
        kind: 'gain_sweep',
        name: `Précalcul batch Max-Q (f0=${ascentParams.notchF0Hz.toFixed(2)}Hz, D1=${ascentParams.distributedAeroFlex})`,
        kpValues: [0.85, 0.92, 1.05, 1.2],
        kdValues: [0.67, 0.85, 1.0],
        notchF0Hz: ascentParams.notchF0Hz,
        notchZetaNum: ascentParams.notchZetaNum,
        notchZetaDen: ascentParams.notchZetaDen,
        useNotch: ascentParams.useNotch,
        distributedAeroFlex: ascentParams.distributedAeroFlex,
      },
      'ui_batch',
    );
    const res = await saveArtifacts([batchNode, paramNode]);
    allArtifacts = (await loadArtifacts()).artifacts;
    loadParamSetById(paramNode.id);
    showToast(
      tr(`Batch sauvegardé (${res.storage}) : <strong>${batchNode.id}</strong> → <strong>${paramNode.id}</strong> · <a href="../tracabilite/index.html?focus=${encodeURIComponent(paramNode.id)}">Ouvrir le graphe →</a>`, `Batch saved (${res.storage}): <strong>${batchNode.id}</strong> → <strong>${paramNode.id}</strong> · <a href="../tracabilite/index.html?focus=${encodeURIComponent(paramNode.id)}">Open the graph →</a>`),
    );
  } else {
    const { batchNode, paramNode } = runPrecomputeLandingBatchArtifacts(
      retSpec,
      'veh-falcon9-b5',
      {
        kind: 'falcon9_landing_grid',
        name: 'Précalcul batch Enveloppe Atterrissage Falcon 9',
        laws: ['hoverslam-1d-vertical', 'closed-form-spring', 'convex-free-tf'],
        x0ValuesM: [-150, 0, 150, 225],
        windValuesMS: [-15, 0, 15],
      },
      'ui_batch',
    );
    const res = await saveArtifacts([batchNode, paramNode]);
    allArtifacts = (await loadArtifacts()).artifacts;
    loadParamSetById(paramNode.id);
    if (mode === 'full_return') runFullReturn(true);
    else runHoverslam(true);
    showToast(
      tr(`Batch sauvegardé (${res.storage}) : <strong>${batchNode.id}</strong> → <strong>${paramNode.id}</strong> · <a href="../tracabilite/index.html?focus=${encodeURIComponent(paramNode.id)}">Ouvrir le graphe →</a>`, `Batch saved (${res.storage}): <strong>${batchNode.id}</strong> → <strong>${paramNode.id}</strong> · <a href="../tracabilite/index.html?focus=${encodeURIComponent(paramNode.id)}">Open the graph →</a>`),
    );
  }
});

// Sauvegarder une révision live fille dans le graphe de traçabilité
el('btn-save-params').addEventListener('click', async () => {
  if (mode === 'ascent') {
    const label = `Ascension live (kp=${ascentParams.kp.toFixed(1)}, kd=${ascentParams.kd.toFixed(1)}, kick=${ascentParams.kickDeg}°)`;
    const node = createLiveParamSetArtifact(
      activeAscentParamId,
      'veh-falcon9-b5',
      label,
      { ...ascentParams },
      {
        kp: ascentParams.kp,
        kd: ascentParams.kd,
        kickDeg: ascentParams.kickDeg,
        throttleMinPct: Math.round(ascentParams.throttleMin * 100),
      },
      'pass',
    );
    const res = await saveArtifacts([node]);
    allArtifacts = (await loadArtifacts()).artifacts;
    loadParamSetById(node.id);
    showToast(tr(`Révision sauvegardée (${res.storage}) : <strong>${node.id}</strong> (parent : ${node.parentIds[0]})`, `Revision saved (${res.storage}): <strong>${node.id}</strong> (parent: ${node.parentIds[0]})`));
  } else {
    const label = `Retour live (${landingParams.guidanceLaw}, corr=${landingParams.corridorFrac.toFixed(2)}, tilt=${landingParams.maxTiltDeg}°)`;
    const node = createLiveParamSetArtifact(
      activeLandingParamId,
      'veh-falcon9-b5',
      label,
      { ...landingParams },
      {
        guidanceLaw: landingParams.guidanceLaw,
        corridorFrac: landingParams.corridorFrac,
        maxTiltDeg: landingParams.maxTiltDeg,
        gateAltM: landingParams.gateAltM,
        lateralLeadS: landingParams.lateralLeadS,
      },
      'pass',
    );
    const res = await saveArtifacts([node]);
    allArtifacts = (await loadArtifacts()).artifacts;
    loadParamSetById(node.id);
    showToast(tr(`Révision sauvegardée (${res.storage}) : <strong>${node.id}</strong> (parent : ${node.parentIds[0]})`, `Revision saved (${res.storage}): <strong>${node.id}</strong> (parent: ${node.parentIds[0]})`));
  }
});

// Enregistrer le run courant dans le graphe de traçabilité
el('btn-save-run').addEventListener('click', async () => {
  let runNode: ArtifactNode;
  if (mode === 'ascent') {
    const altKm = Number((lastAscentView.diag[DIAG_INDEX.ALT_M]! / 1000).toFixed(2));
    runNode = createSimRunArtifact(
      activeAscentParamId,
      'veh-falcon9-b5',
      `Run Ascension 6-DOF (t=${lastAscentView.t.toFixed(0)}s, h=${altKm}km)`,
      { mode: 'ascent', tS: Number(lastAscentView.t.toFixed(1)), dirtyLive: paramsDirty },
      {
        altKm,
        vAirMS: Math.round(lastAscentView.diag[DIAG_INDEX.V_AIR_M_S]!),
        maxQkPa: Number((ascentMaxQPa / 1000).toFixed(1)),
        mach: Number(lastAscentView.diag[DIAG_INDEX.MACH]!.toFixed(2)),
      },
      altKm > 10 ? 'pass' : 'warn',
    );
  } else if (mode === 'full_return' && fullResult) {
    runNode = createSimRunArtifact(
      activeLandingParamId,
      'veh-falcon9-b5',
      `Run Retour 180° (${fullResult.outcome}, x=${fullResult.xContactM.toFixed(1)}m)`,
      { mode: 'full_return', windMS: Number(el<HTMLInputElement>('in-wind').value), guidanceLaw: landingParams.guidanceLaw },
      {
        outcome: fullResult.outcome,
        xContactM: Number(fullResult.xContactM.toFixed(2)),
        vContactMS: Number(fullResult.vContactMS.toFixed(2)),
        tiltDeg: Number(fullResult.tiltContactDeg.toFixed(2)),
        propRemKg: Math.round(fullResult.propellantRemainingKg),
      },
      fullResult.outcome === 'pose' ? 'pass' : 'fail',
    );
  } else if (hoverResult) {
    runNode = createSimRunArtifact(
      activeLandingParamId,
      'veh-falcon9-b5',
      `Run Hoverslam (${hoverResult.outcome}, x=${hoverResult.xContactM.toFixed(1)}m)`,
      {
        mode: 'hoverslam',
        x0M: Number(el<HTMLInputElement>('in-x0').value),
        windMS: Number(el<HTMLInputElement>('in-wind').value),
        massErrPct: Number(el<HTMLInputElement>('in-merr').value),
        guidanceLaw: landingParams.guidanceLaw,
      },
      {
        outcome: hoverResult.outcome,
        xContactM: Number(hoverResult.xContactM.toFixed(2)),
        vContactMS: Number(hoverResult.vContactMS.toFixed(2)),
        vxContactMS: Number(hoverResult.vxContactMS.toFixed(2)),
        propUsedKg: Math.round(hoverResult.propellantUsedKg),
      },
      hoverResult.outcome === 'pose' ? 'pass' : 'fail',
    );
  } else {
    return;
  }

  const res = await saveArtifacts([runNode]);
  allArtifacts = (await loadArtifacts()).artifacts;
  showToast(
    tr(`Run enregistré (${res.storage}) : <strong>${runNode.id}</strong> · <a href="../tracabilite/index.html?focus=${encodeURIComponent(runNode.id)}">Voir dans le graphe →</a>`, `Run saved (${res.storage}): <strong>${runNode.id}</strong> · <a href="../tracabilite/index.html?focus=${encodeURIComponent(runNode.id)}">View in graph →</a>`),
  );
});

el('btn-compare').addEventListener('click', () => {
  const x0M = Number(el<HTMLInputElement>('in-x0').value);
  const windHorizontalMS = Number(el<HTMLInputElement>('in-wind').value);
  const massErrorFrac = Number(el<HTMLInputElement>('in-merr').value) / 100.0;
  const laws = [
    new VerticalHoverslamGuidance(landingParams.corridorFrac),
    new SpringClosedFormGuidance({ corridorFrac: landingParams.corridorFrac, wLat: landingParams.wLat, zetaLat: landingParams.zetaLat }),
    new ConvexFreeTfGuidance({
      corridorFrac: landingParams.corridorFrac,
      maxTiltDeg: landingParams.maxTiltDeg,
      gateAltM: landingParams.gateAltM,
      lateralLeadS: landingParams.lateralLeadS,
    }),
  ];
  const rows = laws.map((law) => simulateLandingBurn(retSpec, law, { x0M, windHorizontalMS, massErrorFrac }));
  el('cmp-panel').style.display = 'block';
  el('cmp-table').innerHTML =
    tr('<table class="cmp"><thead><tr><th>Loi</th><th>Issue</th><th>x [m]</th><th>vz [m/s]</th><th>vx [m/s]</th><th>Incl. [°]</th><th>Ergols [kg]</th></tr></thead><tbody>', '<table class="cmp"><thead><tr><th>Law</th><th>Outcome</th><th>x [m]</th><th>vz [m/s]</th><th>vx [m/s]</th><th>Tilt [°]</th><th>Propellant [kg]</th></tr></thead><tbody>') +
    rows
      .map(
        (r) =>
          `<tr><td>${r.guidanceName}</td><td><span class="badge ${r.outcome === 'pose' ? 'ok' : 'err'}">${outcomeLabel(r.outcome, false)}</span></td>` +
          `<td>${r.xContactM.toFixed(2)}</td><td>${r.vContactMS.toFixed(2)}</td><td>${r.vxContactMS.toFixed(2)}</td>` +
          `<td>${r.tiltContactDeg.toFixed(2)}</td><td>${r.propellantUsedKg.toFixed(0)}</td></tr>`,
      )
      .join('') +
    '</tbody></table>';
});

window.addEventListener('resize', () => {
  cockpitViewCtrl.resize();
});

// ============================================================================
// 4. INITIALISATION ASYNCHRONE (CHARGEMENT ARTEFACTS + ?paramSet=...)
// ============================================================================

/** Véhicule demandé par `study=` : lu dans l'artefact d'étude (study.vehicleId), repli Falcon 9 si inconnu. */
function roStudyVehicleId(): string {
  const node = allArtifacts.find((n) => n.id === RO_STUDY && n.kind === 'study_case');
  const fromNode = node?.study?.vehicleId ?? node?.vehicleId;
  if (fromNode) return fromNode;
  return RO_STUDY.includes('generique') ? 'veh-generique-n2' : 'veh-falcon9-b5';
}

function roShowUnsupported(vehicleId: string): void {
  const note = el('ro-note');
  note.textContent = tr(
    'Le cockpit 3D ne simule que le Falcon 9 : il n\u2019existe pas de simulation 3D du micro-lanceur générique. Passez en mode ordinateur pour cette étude.',
    'The 3D cockpit only simulates the Falcon 9: there is no 3D simulation of the generic micro-launcher. Switch to desktop mode for this study.',
  );
  note.hidden = false;
  document.body.classList.add('ro-unsupported');
  el('ro-end').hidden = true;
  roPost('unsupported', { vehicleId, reason: 'cockpit-falcon9-only' });
}

/** Option d'affichage facultative `scale=trajectory|rocket` (même bascule que les boutons 1:1 / Traj ; défaut inchangé). */
function roApplyView(): void {
  const scale = roParams.get('scale');
  if (RO && (scale === 'trajectory' || scale === 'rocket')) cockpitViewCtrl.setScaleMode(scale);
}

if (RO) {
  window.addEventListener('message', (ev: MessageEvent) => {
    if (ev.origin !== window.location.origin) return;
    const d = ev.data as { type?: string; cmd?: string } | null;
    if (!d || d.type !== 'pf-cockpit-cmd' || !roLive) return;
    if (d.cmd === 'play' && !playing) btnPlayPause.click();
    else if (d.cmd === 'pause' && playing) btnPlayPause.click();
    else if (d.cmd === 'restart') applyMode(mode);
  });
}
let roLive = false;

// Mode cinéma : après quelques secondes sans toucher l'écran, tous les affichages se retirent pour laisser la visualisation ;
// le moindre contact les ramène. Actif seulement pendant la lecture (pas en pause, pas après la fin).
const RO_IDLE_MS = 4000;
let roIdleTimer = 0;
let roIsIdle = false;
function roSetIdle(idle: boolean): void {
  if (idle === roIsIdle) return;
  roIsIdle = idle;
  document.body.classList.toggle('ro-idle', idle);
  roPost(idle ? 'idle' : 'active');
}
function roArmIdle(): void {
  window.clearTimeout(roIdleTimer);
  roIdleTimer = window.setTimeout(() => {
    if (roLive && playing && !roEndedSent) roSetIdle(true);
    else roArmIdle();
  }, RO_IDLE_MS);
}
if (RO) {
  for (const evt of ['pointerdown', 'pointermove', 'touchstart', 'wheel', 'keydown'] as const) {
    window.addEventListener(evt, () => { roSetIdle(false); roArmIdle(); }, { passive: true, capture: true });
  }
  roArmIdle();
}

async function boot(): Promise<void> {
  const loaded = await loadArtifacts();
  allArtifacts = loaded.artifacts;
  const sb = el('storage-badge');
  sb.textContent = loaded.storage === 'disk' ? tr('DISQUE data/artifacts/', 'DISK data/artifacts/') : 'LOCALSTORAGE';

  const roMode: CockpitMode | null =
    RO && (RO_MODE_PARAM === 'ascent' || RO_MODE_PARAM === 'full_return' || RO_MODE_PARAM === 'hoverslam') ? RO_MODE_PARAM : null;
  if (RO) {
    if (roMode) mode = roMode;
    const vehicleId = roStudyVehicleId();
    if (vehicleId !== 'veh-falcon9-b5') {
      roShowUnsupported(vehicleId);
      return;
    }
    document.querySelector<HTMLButtonElement>(`#speed-pills button[data-speed="${RO_DEFAULT_SPEED}"]`)?.click();
  }

  const urlParams = new URLSearchParams(window.location.search);
  const requestedParamId = urlParams.get('paramSet');
  if (requestedParamId) {
    const node = allArtifacts.find((n) => n.id === requestedParamId && n.kind === 'param_set');
    if (node?.params) {
      loadParamSetById(node.id);
      const targetMode: CockpitMode = roMode ?? (node.params.domain === 'ascent' ? 'ascent' : 'full_return');
      el<HTMLSelectElement>('in-mode').value = targetMode;
      applyMode(targetMode);
      roApplyView();
      animate();
      roLive = true;
      roPost('ready');
      return;
    }
  }

  const startMode: CockpitMode = roMode ?? 'ascent';
  el<HTMLSelectElement>('in-mode').value = startMode;
  applyMode(startMode);
  roApplyView();
  animate();
  roLive = true;
  roPost('ready');
}

void boot();
