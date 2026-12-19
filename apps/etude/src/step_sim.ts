import * as THREE from 'three';
import {
  DEG_TO_RAD,
  DIAG_INDEX,
  RAD_TO_DEG,
  STATE_INDEX,
  tr,
  type ArtifactNode,
  type LandingRegulatorParams,
  type ScenarioSpec,
} from '@projetfusee/specs';
import {
  RocketKernel,
  simulateFullReturn,
  simulateLandingBurn,
  type FullReturnResult,
  type LandingBurnResult,
} from '@projetfusee/kernel';
import {
  FLIGHT_STATEFLOW_META,
  GravityTurnController,
  ManualActuatorController,
  NeuralAscentController,
  resolveAscentMlpSpec,
  createLandingGuidanceFromParams,
  type PilotFlightMode,
} from '@projetfusee/gnc';
import {
  createLiveParamSetArtifact,
  createSimRunArtifact,
  runAscentMonteCarlo3D,
  runLandingMonteCarloBarge,
} from '@projetfusee/analysis';
import { saveArtifacts } from '../../shared/artifacts_client.js';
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
import { FreeFlightPanel } from '../../shared/free_flight_panel.js';
import { ASCENT_MLP_ARCH, ASCENT_MLP_FIRST_HIDDEN, ASCENT_MLP_WEIGHTS, LANDING_MLP_ARCH } from './mlp_arch.js';
import {
  getParamSetsForStudy,
  getVehicleEntry,
  nominalF9ReturnRef,
  outcomeLabel,
  persistStudyCase,
  propF9Spec,
  propGenSpec,
  reloadArtifactsIntoState,
  type StudyWorkbenchState,
} from './state.js';

type SimUseCase = 'ascent' | 'full_return' | 'hoverslam' | 'free_pad' | 'free_approach';

/** Le moniteur n'affiche que les premiers neurones de la 1re couche cachée (télémétrie tronquée dans gnc). */
const NN_MONITOR_BARS = 8;
const NBSP = '\u00a0';
const playLabel = (on: boolean): string => (on ? `⏸ ${tr('Pause', 'Pause')}` : `▶ ${tr('Lecture', 'Play')}`);

export function mountStepSim(
  root: HTMLElement,
  st: StudyWorkbenchState,
  onMetaUpdated: () => void,
): () => void {
  const veh = getVehicleEntry(st);
  const propSpec = st.vehicleId === 'veh-falcon9-b5' ? propF9Spec : propGenSpec;
  const retSpec = veh.spec.firstStageReturn;
  const tAscentEnd = st.vehicleId === 'veh-falcon9-b5' ? 162.0 : 120.0;
  // Libellés des portes de contact lus dans la fiche véhicule (mêmes limites que updateGates).
  const gateLim = retSpec?.landingLimits;
  const fmtGate = (x: number): string => String(Number(x.toFixed(2))); // notation HUD (point décimal), comme les autres valeurs du HUD
  const mcTitle = (): string =>
    useCase === 'full_return' || useCase === 'hoverslam'
      ? tr('Lance un faisceau Monte Carlo LHS de l’atterrissage sur barge (décalage x₀, vent, erreur de masse)', 'Runs an LHS Monte Carlo bundle of the drone-ship landing (offset x₀, wind, mass error)')
      : tr('Lance un faisceau Monte Carlo 3D LHS dispersé (poussée, masse, courant-jet, vent de surface, pitchover)', 'Runs a dispersed 3D LHS Monte Carlo bundle (thrust, mass, jet stream, surface wind, pitchover)');

  root.innerHTML = `
    <div class="sim-workbench">
      <section id="etude-sim-section" style="display:flex; flex-direction:column; gap:0.5rem;">
        <div id="etude-viewbar" style="display:flex; justify-content:center; align-items:center;"></div>
        <div class="stage-wrap">
          <div id="etude-vp3d" style="width:100%; height:100%;"></div>
          <div class="hud-layer">
            <div class="hud-top">
              <div class="hud-box">
                <div class="hud-title"><span>${tr('VOL / AÉRO', 'FLIGHT / AERO')}</span><span id="sh-clock">T+000.0 s</span></div>
                <div class="hud-row"><span class="hud-k">ALT</span><span class="hud-v" id="sh-alt">0 m</span></div>
                <div class="hud-row"><span class="hud-k">${tr('PORTÉE', 'DOWNRANGE')}</span><span class="hud-v" id="sh-dr">0.0 km</span></div>
                <div class="hud-row"><span class="hud-k">V_AIR</span><span class="hud-v" id="sh-vair">0 m/s</span></div>
                <div class="hud-row"><span class="hud-k">VZ / VX</span><span class="hud-v" id="sh-vzvx">0 / 0 m/s</span></div>
                <div class="hud-row"><span class="hud-k">MACH / Q</span><span class="hud-v" id="sh-machq">M 0.00 · 0 kPa</span></div>
                <div class="hud-row"><span class="hud-k">α / Q·α</span><span class="hud-v" id="sh-qalpha">0.0°</span></div>
                <div class="hud-row"><span class="hud-k" id="sh-ex1-k">P_AMB</span><span class="hud-v" id="sh-ex1-v">101.3 kPa</span></div>
                <div class="hud-row"><span class="hud-k" id="sh-ex2-k">${tr('POS GÉO', 'GEO POS')}</span><span class="hud-v" id="sh-ex2-v">—</span></div>
                <div class="hud-row" id="sh-row-dv"><span class="hud-k">${tr('ΔV IDÉAL / PERTES', 'IDEAL ΔV / LOSSES')}</span><span class="hud-v" id="sh-dv">—</span></div>
                <div class="hud-row" id="sh-row-orb"><span class="hud-k">${tr('APOGÉE / PÉRIGÉE', 'APOGEE / PERIGEE')}</span><span class="hud-v" id="sh-orb">—</span></div>
              </div>

              <div class="phase-ribbon" id="sh-phases"></div>

              <div class="hud-box">
                <div class="hud-title"><span>${tr('PROPULSION / GNC', 'PROP / GNC')}</span><span id="sh-eng">${veh.shortName}</span></div>
                <div class="hud-row"><span class="hud-k">${tr('POUSSÉE / T/W', 'THRUST / T/W')}</span><span class="hud-v" id="sh-thrust">0 kN</span></div>
                <div class="bar-track"><div class="bar-fill" id="sh-thr-bar" style="width:0%"></div></div>
                <div class="hud-row"><span class="hud-k">${tr('CHARGE N_G', 'LOAD N_G')}</span><span class="hud-v" id="sh-ng">1.00 g</span></div>
                <div class="hud-row"><span class="hud-k">${tr('ERGOLS / MASSE', 'PROP / MASS')}</span><span class="hud-v" id="sh-prop">100%</span></div>
                <div class="bar-track"><div class="bar-fill fuel" id="sh-fuel-bar" style="width:100%"></div></div>
                <div class="hud-row"><span class="hud-k">${tr('TANGAGE θ / ω', 'PITCH θ / ω')}</span><span class="hud-v" id="sh-pitch">0.0°</span></div>
                <div class="hud-row"><span class="hud-k">TVC β</span><span class="hud-v" id="sh-tvc">0.00°</span></div>
                <div class="gimbal-track"><div class="gimbal-center"></div><div class="gimbal-dot" id="sh-tvc-dot" style="left:50%"></div></div>
                <div class="hud-row"><span class="hud-k" id="sh-gnc-k">${tr('PD / LOI', 'PD / LAW')}</span><span class="hud-v" id="sh-gnc-v">—</span></div>
                <div class="hud-row" id="sh-row-cgcp"><span class="hud-k">${tr('MARGE STAT. · μ_c', 'STAT. MARGIN · μ_c')}</span><span class="hud-v" id="sh-cgcp">—</span></div>
                <div class="hud-row" id="sh-row-flex"><span class="hud-k">${tr('FLEX · SLOSH · VENT', 'FLEX · SLOSH · WIND')}</span><span class="hud-v" id="sh-flex">—</span></div>
                <div class="gate-grid" id="sh-gates" style="display:none;">
                  <div class="gate-led" id="sg-x">|X|≤${gateLim ? fmtGate(gateLim.bargeHalfWidthM) : '—'}m</div>
                  <div class="gate-led" id="sg-vz">|VZ|≤${gateLim ? fmtGate(gateLim.vContactMaxMS) : '—'}</div>
                  <div class="gate-led" id="sg-vx">|VX|≤${gateLim ? fmtGate(gateLim.vLatMaxMS) : '—'}</div>
                  <div class="gate-led" id="sg-th">|θ|≤${gateLim ? fmtGate(gateLim.tiltContactMaxDeg) : '—'}°</div>
                </div>
              </div>
            </div>

            <div class="hud-bottom">
              <svg class="attitude-dial" viewBox="-50 -50 100 100" role="img" aria-label="${tr('Assiette', 'Attitude')}">
                <circle cx="0" cy="0" r="46" fill="none" stroke="rgba(56,189,248,0.35)" stroke-width="1" />
                <line x1="-42" y1="0" x2="42" y2="0" stroke="rgba(148,163,184,0.35)" stroke-width="1" stroke-dasharray="3 3" />
                <g id="sh-att-needle">
                  <line x1="0" y1="24" x2="0" y2="-30" stroke="#38bdf8" stroke-width="2.5" />
                  <polygon points="0,-36 -5,-26 5,-26" fill="#38bdf8" />
                  <line x1="-12" y1="0" x2="12" y2="0" stroke="#34d399" stroke-width="1.5" />
                  <line id="sh-att-tvc" x1="0" y1="24" x2="0" y2="38" stroke="#fbbf24" stroke-width="2" />
                </g>
              </svg>

              <div class="transport-bar">
                <button id="sh-play" class="primary">${playLabel(false)}</button>
                <button id="sh-stop">■ ${tr('Arrêt', 'Stop')}</button>
                <input type="range" id="sh-timeline" min="0" max="162" step="1" value="0" aria-label="${tr('Position dans le vol', 'Position in the flight')}" />
                <span class="mono" id="sh-time-txt" style="font-size:0.72rem; color:#93c5fd; min-width:52px; text-align:right;">0.0 s</span>
                <div class="speed-pills" id="sh-speeds" role="group" aria-label="${tr('Vitesse de lecture', 'Playback speed')}">
                  <button data-spd="0.5">${tr('0,5×', '0.5×')}</button>
                  <button data-spd="1">1×</button>
                  <button data-spd="2" class="active" aria-pressed="true">2×</button>
                  <button data-spd="5">5×</button>
                  <button data-spd="15">15×</button>
                </div>
              </div>
            </div>
          </div>
        </div>
      </section>

      <aside class="reg-panel">
        <div class="panel">
          <h3><span>${tr('2d. Cas d’usage &amp; verdict', '2d. Use case &amp; verdict')}</span><span class="badge" id="sh-verdict">${tr('PRÊT', 'READY')}</span></h3>
          <div class="control-group">
            <label><span>${tr(`Cas d’usage (${veh.shortName})`, `Use case (${veh.shortName})`)}</span></label>
            <select id="sh-usecase">
              <option value="ascent">${tr(`1. Lancement 6-DOF (${veh.shortName})`, `1. 6-DOF Launch (${veh.shortName})`)}</option>
              ${veh.supportsReturn ? `<option value="full_return">${tr('2. Retour complet 180° (MECO → Barge)', '2. Full 180° return (MECO → Drone ship)')}</option>` : ''}
              ${veh.supportsReturn ? `<option value="hoverslam">${tr('3. Hoverslam terminal (4 km → Barge)', '3. Terminal hoverslam (4 km → Drone ship)')}</option>` : ''}
              <option value="free_pad">${tr(`4. Vol libre 3D — Pas de tir (${veh.shortName})`, `4. Free 3D flight — Launch pad (${veh.shortName})`)}</option>
              <option value="free_approach">${tr('5. Vol libre 3D — Approche barge 2,5 km', '5. Free 3D flight — Drone-ship approach 2.5 km')}</option>
            </select>
          </div>
          <div class="muted" style="font-size:0.74rem; margin-bottom:0.5rem;">
            ${tr(`Physiques actives (2b)${NBSP}:`, 'Active physics (2b):')} J₂=${st.physicsFlags.earthJ2 ? 'ON' : 'OFF'} · US76=${st.physicsFlags.atmosphere ? 'ON' : 'OFF'} · CG/CP=${st.physicsFlags.cgCpMigration ? 'ON' : 'OFF'} · Flex=${st.physicsFlags.flexBending3D ? 'ON' : 'OFF'} · Slosh=${st.physicsFlags.slosh3D ? 'ON' : 'OFF'} · Notch=${st.ascentParams.useNotch ? 'ON' : 'OFF'}${veh.supportsReturn ? ` · ${tr('Rétro', 'Retro')}=${st.returnPhysicsFlags.enableRetroScreening ? 'ON' : 'OFF'}` : ''}
          </div>
          <div id="sh-ret-scen" style="display:none;">
            <div class="control-group" id="sh-grp-x0"><label><span>${tr('Décalage x₀ [m]', 'Offset x₀ [m]')}</span><strong id="sh-v-x0">150</strong></label>
              <input id="sh-x0" type="range" min="-225" max="225" step="15" value="150" /></div>
            <div class="control-group"><label><span>${tr('Vent horizontal [m/s]', 'Horizontal wind [m/s]')}</span><strong id="sh-v-wind">0</strong></label>
              <input id="sh-wind" type="range" min="-20" max="20" step="1" value="0" /></div>
            <div class="control-group" id="sh-grp-merr"><label><span>${tr('Erreur masse [%]', 'Mass error [%]')}</span><strong id="sh-v-merr">0</strong></label>
              <input id="sh-merr" type="range" min="-10" max="10" step="1" value="0" /></div>
          </div>
        </div>

        <div class="panel">
          <h3><span id="sh-panel-title">${tr('Pilotage &amp; réglage actif', 'Control &amp; active setting')}</span><span class="badge" id="sh-dirty">${tr('CHARGÉ', 'LOADED')}</span></h3>
          <div id="sh-ff-root"></div>
          <div id="sh-auto-reg-box">
          <div class="control-group">
            <label><span>${tr('Jeu de paramètres sauvegardé', 'Saved parameter set')}</span></label>
            <select id="sh-param-sel"></select>
          </div>
          <div id="sh-param-trace" class="muted" style="font-size:0.74rem; margin-bottom:0.55rem;"></div>

          <div id="sh-live-ascent">
            <div style="display:flex; gap:0.35rem; margin-bottom:0.45rem;">
              <button id="sh-arch-pid" class="${st.ascentParams.controlArchitecture !== 'neural_mlp' ? 'primary' : ''}" style="flex:1; font-size:0.72rem; padding:0.26rem 0.4rem;" aria-pressed="${st.ascentParams.controlArchitecture !== 'neural_mlp'}">⚙️ PID Stateflow</button>
              <button id="sh-arch-mlp" class="${st.ascentParams.controlArchitecture === 'neural_mlp' ? 'primary' : ''}" style="flex:1; font-size:0.72rem; padding:0.26rem 0.4rem;" aria-pressed="${st.ascentParams.controlArchitecture === 'neural_mlp'}" title="${tr(`MLP ${ASCENT_MLP_ARCH} · ${ASCENT_MLP_WEIGHTS} poids`, `MLP ${ASCENT_MLP_ARCH} · ${ASCENT_MLP_WEIGHTS} weights`)}">🧠 ${tr('Réseau MLP', 'MLP network')}</button>
            </div>
            <div id="sh-nn-mon" style="display:${st.ascentParams.controlArchitecture === 'neural_mlp' ? 'block' : 'none'}; margin-bottom:0.45rem; padding:0.38rem 0.5rem; border-radius:6px; border:1px solid rgba(192,132,252,0.4); background:rgba(192,132,252,0.1); font-size:0.69rem;">
              <div style="display:flex; justify-content:space-between; color:#e9d5ff; margin-bottom:0.22rem;">
                <strong>🧠 ${tr(`Activations MLP (${NN_MONITOR_BARS} premiers neurones sur ${ASCENT_MLP_FIRST_HIDDEN}, 1re couche cachée)`, `MLP activations (first ${NN_MONITOR_BARS} of ${ASCENT_MLP_FIRST_HIDDEN} neurons, 1st hidden layer)`)}</strong>
                <span id="sh-nn-eq" class="mono">—</span>
              </div>
              <div id="sh-nn-bars" style="display:grid; grid-template-columns:repeat(${NN_MONITOR_BARS},1fr); gap:3px; height:18px; align-items:end;"></div>
            </div>
            <div class="control-group"><label><span>${tr('k_p (réglage en vol)', 'k_p (live, in flight)')}</span><strong id="sh-v-kp">${st.ascentParams.kp.toFixed(2)}</strong></label>
              <input id="sh-kp" type="range" min="${st.vehicleId === 'veh-falcon9-b5' ? 1.5 : 0.5}" max="${st.vehicleId === 'veh-falcon9-b5' ? 8.0 : 2.0}" step="0.05" value="${st.ascentParams.kp}" /></div>
            <div class="control-group"><label><span>${tr('k_d (réglage en vol)', 'k_d (live, in flight)')}</span><strong id="sh-v-kd">${st.ascentParams.kd.toFixed(2)}</strong></label>
              <input id="sh-kd" type="range" min="${st.vehicleId === 'veh-falcon9-b5' ? 1.0 : 0.3}" max="${st.vehicleId === 'veh-falcon9-b5' ? 6.5 : 1.5}" step="0.05" value="${st.ascentParams.kd}" /></div>
            <div class="control-group"><label><span>${tr('Pitchover [°]', 'Pitchover [°]')}</span><strong id="sh-v-kick">${st.ascentParams.kickDeg.toFixed(1)}</strong></label>
              <input id="sh-kick" type="range" min="1.5" max="10" step="0.5" value="${st.ascentParams.kickDeg}" /></div>
            <div class="control-group"><label><span>${tr('Creux Max-Q [%]', 'Max-Q bucket [%]')}</span><strong id="sh-v-thr">${Math.round(st.ascentParams.throttleMin * 100)}</strong></label>
              <input id="sh-thr" type="range" min="55" max="100" step="1" value="${Math.round(st.ascentParams.throttleMin * 100)}" /></div>
          </div>

          <div id="sh-live-landing" style="display:none;">
            <div class="control-group"><label><span>${tr('Loi de guidage', 'Guidance law')}</span></label>
              <select id="sh-law">
                <option value="convex-free-tf">${tr('Convexe, temps final libre t_f*', 'Convex, free final time t_f*')}</option>
                <option value="closed-form-spring">${tr('Forme fermée (ZEM/ZEV + ressort)', 'Closed form (ZEM/ZEV + spring)')}</option>
                <option value="hoverslam-1d-vertical">${tr('Hoverslam 1D vertical', 'Vertical 1D hoverslam')}</option>
                <option value="neural-mlp">🧠 ${tr(`Réseau de neurones (MLP ${LANDING_MLP_ARCH})`, `Neural network (MLP ${LANDING_MLP_ARCH})`)}</option>
              </select></div>
            <div class="control-group"><label><span>${tr('Couloir d’allumage', 'Ignition corridor')}</span><strong id="sh-v-corr">${st.landingParams.corridorFrac.toFixed(2)}</strong></label>
              <input id="sh-corr" type="range" min="0.2" max="0.8" step="0.02" value="${st.landingParams.corridorFrac}" /></div>
            <div class="control-group"><label><span>${tr('Inclinaison max [°]', 'Max tilt [°]')}</span><strong id="sh-v-tilt">${st.landingParams.maxTiltDeg}</strong></label>
              <input id="sh-tilt" type="range" min="6" max="36" step="1" value="${st.landingParams.maxTiltDeg}" /></div>
            <div class="control-group"><label><span>${tr('Porte verticale [m]', 'Vertical gate [m]')}</span><strong id="sh-v-gate">${st.landingParams.gateAltM}</strong></label>
              <input id="sh-gate" type="range" min="20" max="140" step="5" value="${st.landingParams.gateAltM}" /></div>
            <div class="control-group"><label><span>${tr('Avance latérale [s]', 'Lateral lead [s]')}</span><strong id="sh-v-lead">${st.landingParams.lateralLeadS.toFixed(1)}</strong></label>
              <input id="sh-lead" type="range" min="0.5" max="4.5" step="0.1" value="${st.landingParams.lateralLeadS}" /></div>
          </div>

          <div style="display:flex; gap:0.4rem; flex-wrap:wrap; margin-top:0.45rem;">
            <button id="sh-save-rev" class="primary">${tr('Sauver la révision live', 'Save live revision')}</button>
          </div>
          </div>
          <div style="display:flex; gap:0.4rem; flex-wrap:wrap; margin-top:0.45rem;">
            <button id="sh-save-run">${tr('Enregistrer ce run', 'Save this run')}</button>
            <button id="sh-replay">${tr('Rejouer T+0', 'Replay T+0')}</button>
            <button id="sh-mc-run">🎲 Monte Carlo 3D</button>
          </div>
          <div id="sh-mc-box" style="display:none; margin-top:0.5rem; padding:0.48rem 0.6rem; border-radius:6px; border:1px solid rgba(245,158,11,0.45); background:rgba(245,158,11,0.1); color:#fde68a; font-size:0.73rem; line-height:1.4;"></div>
          <div id="sh-toast" style="display:none; margin-top:0.5rem; padding:0.42rem 0.55rem; border-radius:6px; border:1px solid rgba(52,211,153,0.45); background:rgba(52,211,153,0.12); color:#a7f3d0; font-size:0.75rem;"></div>
        </div>
      </aside>
    </div>
  `;

  const q = <T extends HTMLElement>(id: string) => root.querySelector<T>(`#${id}`)!;
  const vp = q<HTMLDivElement>('etude-vp3d');

  // --- Scène Three.js + Dôme atmosphérique ---
  const scene = new THREE.Scene();
  const fog = new THREE.FogExp2(0x8ec5ea, 0.00022);
  scene.fog = fog;
  const renderer = new THREE.WebGLRenderer({ antialias: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  renderer.setSize(Math.max(vp.clientWidth, 300), Math.max(vp.clientHeight, 300));
  vp.appendChild(renderer.domElement);

  const ambientLight = new THREE.AmbientLight(0xb8d8f2, 1.05);
  scene.add(ambientLight);
  const sun = new THREE.DirectionalLight(0xfff8eb, 1.45);
  sun.position.set(160, 260, 140);
  scene.add(sun);

  const skyUniforms = { uAltKm: { value: 0.0 }, uSunDir: { value: new THREE.Vector3(0.42, 0.58, 0.69).normalize() } };
  const skyDome = new THREE.Mesh(
    new THREE.SphereGeometry(28000, 36, 24),
    new THREE.ShaderMaterial({
      side: THREE.BackSide,
      depthWrite: false,
      fog: false,
      uniforms: skyUniforms,
      vertexShader: `varying vec3 vDir; void main(){ vDir=normalize(position); gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.0); }`,
      fragmentShader: `
        uniform float uAltKm; uniform vec3 uSunDir; varying vec3 vDir;
        void main(){
          vec3 dir=normalize(vDir);
          float sp=clamp(uAltKm/55.0,0.0,1.0), st=clamp(uAltKm/22.0,0.0,1.0);
          float dip=-0.015-0.16*sqrt(clamp(uAltKm/150.0,0.0,1.0));
          float el=dir.y-dip;
          vec3 zC=mix(mix(vec3(0.14,0.38,0.72),vec3(0.03,0.08,0.22),st),vec3(0.008,0.014,0.032),sp);
          vec3 hC=mix(mix(vec3(0.66,0.84,0.96),vec3(0.30,0.62,0.90),st),vec3(0.14,0.44,0.82),sp);
          vec3 gC=mix(vec3(0.06,0.22,0.40),vec3(0.03,0.11,0.26),sp);
          vec3 col = el>=0.0
            ? mix(hC,zC,pow(clamp(el,0.0,1.0),mix(0.55,0.16,sp))) + vec3(0.28,0.58,0.92)*exp(-el*mix(7.0,26.0,sp))*mix(0.32,0.65,sp)
            : mix(hC*0.78,gC,pow(clamp(-el*5.5,0.0,1.0),0.65));
          float sd=max(dot(dir,uSunDir),0.0);
          col += vec3(1.0,0.93,0.80)*pow(sd,14.0)*mix(0.22,0.08,sp) + vec3(1.0,0.97,0.90)*pow(sd,180.0)*0.65;
          gl_FragColor=vec4(col,1.0);
        }
      `,
    }),
  );
  skyDome.renderOrder = -2;
  scene.add(skyDome);

  const starPos = new Float32Array(1200 * 3);
  let sd = 133791;
  const rnd = () => ((sd = (sd * 1664525 + 1013904223) >>> 0) / 4294967296);
  for (let i = 0; i < 1200; i += 1) {
    const th = 2 * Math.PI * rnd();
    const ph = Math.acos(2 * rnd() - 1);
    starPos[i * 3] = 24000 * Math.sin(ph) * Math.cos(th);
    starPos[i * 3 + 1] = 24000 * Math.cos(ph);
    starPos[i * 3 + 2] = 24000 * Math.sin(ph) * Math.sin(th);
  }
  const starGeo = new THREE.BufferGeometry();
  starGeo.setAttribute('position', new THREE.BufferAttribute(starPos, 3));
  const starMat = new THREE.PointsMaterial({ color: 0xe8f1ff, size: 42, transparent: true, opacity: 0, depthWrite: false, fog: false });
  const starField = new THREE.Points(starGeo, starMat);
  starField.renderOrder = -1;
  scene.add(starField);

  const cloudGroup = new THREE.Group();
  const cloudMat = new THREE.MeshBasicMaterial({ color: 0xdbeafe, transparent: true, opacity: 0.22, depthWrite: false, side: THREE.DoubleSide });
  for (let i = 0; i < 32; i += 1) {
    const puff = new THREE.Mesh(new THREE.CircleGeometry(60 + rnd() * 130, 14), cloudMat);
    puff.rotation.x = -Math.PI / 2;
    const ang = rnd() * Math.PI * 2;
    const dist = 160 + rnd() * 2200;
    puff.position.set(Math.cos(ang) * dist, 155 + (rnd() - 0.5) * 40, Math.sin(ang) * dist);
    cloudGroup.add(puff);
  }
  scene.add(cloudGroup);

  const dayFog = new THREE.Color(0x9bcce9);
  const stratoFog = new THREE.Color(0x1f4978);
  const spaceFog = new THREE.Color(0x050b18);
  const dayAmb = new THREE.Color(0xb8d8f2);
  const spaceAmb = new THREE.Color(0x4b6588);

  const updateSky = (altM: number) => {
    const altKm = Math.max(0, altM / 1000);
    const sf = Math.min(1, altKm / 20);
    const sp = Math.min(1, altKm / 55);
    skyUniforms.uAltKm.value = altKm;
    starMat.opacity = Math.max(0, Math.min(0.92, (altKm - 8) / 35));
    fog.color.copy(dayFog).lerp(stratoFog, sf).lerp(spaceFog, sp);
    fog.density = 0.00022 * Math.pow(1 - Math.min(1, altKm / 30), 1.6);
    ambientLight.color.copy(dayAmb).lerp(spaceAmb, sp);
    ambientLight.intensity = 1.05 - 0.5 * sp;
    cloudMat.opacity = 0.22 * (1 - Math.min(1, altKm / 35));
  };

  const MAX_TRAJ_PTS = 12_000;
  const trajPosArr = new Float32Array(MAX_TRAJ_PTS * 3);
  const trajPosAttr = new THREE.BufferAttribute(trajPosArr, 3);
  const trajGeom = new THREE.BufferGeometry();
  trajGeom.setAttribute('position', trajPosAttr);
  trajGeom.setDrawRange(0, 0);
  const trajLine = new THREE.Line(
    trajGeom,
    new THREE.LineBasicMaterial({ color: 0x22d3ee, transparent: true, opacity: 0.95, fog: false }),
  );
  trajLine.frustumCulled = false;
  trajLine.renderOrder = 3;

  const trajPoints = new THREE.Points(
    trajGeom,
    new THREE.PointsMaterial({
      color: 0x7dd3fc,
      size: 4.5,
      sizeAttenuation: false,
      transparent: true,
      opacity: 0.9,
      fog: false,
    }),
  );
  trajPoints.frustumCulled = false;
  trajPoints.renderOrder = 4;

  const groundPosArr = new Float32Array(MAX_TRAJ_PTS * 3);
  const groundPosAttr = new THREE.BufferAttribute(groundPosArr, 3);
  const groundGeom = new THREE.BufferGeometry();
  groundGeom.setAttribute('position', groundPosAttr);
  groundGeom.setDrawRange(0, 0);
  const groundTrackLine = new THREE.Line(
    groundGeom,
    new THREE.LineBasicMaterial({ color: 0xfbbf24, transparent: true, opacity: 0.7, fog: false }),
  );
  groundTrackLine.frustumCulled = false;
  groundTrackLine.renderOrder = 2;

  const updateTrajectoryLines = (pts: readonly THREE.Vector3[]) => {
    const n = Math.min(pts.length, MAX_TRAJ_PTS);
    const step = pts.length > MAX_TRAJ_PTS ? pts.length / MAX_TRAJ_PTS : 1;
    for (let i = 0; i < n; i += 1) {
      const p = pts[Math.min(pts.length - 1, Math.floor(i * step))]!;
      trajPosArr[i * 3] = p.x;
      trajPosArr[i * 3 + 1] = p.y;
      trajPosArr[i * 3 + 2] = p.z;
      groundPosArr[i * 3] = p.x;
      groundPosArr[i * 3 + 1] = 0.65;
      groundPosArr[i * 3 + 2] = p.z;
    }
    trajPosAttr.needsUpdate = true;
    groundPosAttr.needsUpdate = true;
    trajGeom.setDrawRange(0, n);
    groundGeom.setDrawRange(0, n);
  };

  const earthView = new EarthOrbitalView();
  let currentAltM = 0;
  let lastEarthSample: EarthTelemetrySample | null = null;
  let fullEarthPts: THREE.Vector3[] = [];
  let hoverEarthPts: THREE.Vector3[] = [];
  let refreshActiveFrame: (() => void) | null = null;

  const hudKpiEls = Array.from(root.querySelectorAll<HTMLElement>('.hud-top, .attitude-dial'));
  const viewCtrl = new SimViewController({
    container: vp,
    renderer,
    scene,
    earthView,
    initialMode: 'z',
    initialOrtho: true,
    initialTrace: true,
    initialHud: true,
    toolbarContainer: q<HTMLDivElement>('etude-viewbar'),
    backgroundObjects: [skyDome, starField],
    trajectoryObjects: [trajLine, trajPoints, groundTrackLine],
    hudElements: hudKpiEls,
    fullscreenTarget: q<HTMLElement>('etude-sim-section'),
    onBeforeCameraRender: (cam) => {
      skyDome.position.copy(cam.position);
      starField.position.copy(cam.position);
    },
    onScaleModeChange: () => {
      refreshActiveFrame?.();
    },
  });
  const camTarget = new THREE.Vector3(0, 20, 0);
  let camBaseDist = st.vehicleId === 'veh-generique-n2' ? 85 : 165;

  const worldGroup = new THREE.Group();
  scene.add(worldGroup);

  const scaleGuides = createWorldScaleGuides();
  worldGroup.add(scaleGuides);

  const ocean = new THREE.Mesh(
    new THREE.PlaneGeometry(60000, 60000),
    new THREE.MeshStandardMaterial({ color: 0x0f355c, roughness: 0.62, metalness: 0.18 }),
  );
  ocean.rotation.x = -Math.PI / 2;
  scene.add(ocean);
  const grid = new THREE.GridHelper(800, 40, 0x264166, 0x152740);
  grid.position.y = 0.08;
  worldGroup.add(grid);

  const barge = new THREE.Group();
  const deck = new THREE.Mesh(new THREE.BoxGeometry(50, 2.2, 90), new THREE.MeshStandardMaterial({ color: 0x243247, roughness: 0.8 }));
  deck.position.y = 1.1;
  barge.add(deck);
  const ring = new THREE.Mesh(new THREE.RingGeometry(11, 13, 36), new THREE.MeshBasicMaterial({ color: 0xfbbf24, side: THREE.DoubleSide }));
  ring.rotation.x = -Math.PI / 2;
  ring.position.y = 2.26;
  barge.add(ring);
  worldGroup.add(barge);

  const isMicroN2 = st.vehicleId === 'veh-generique-n2';
  const tower = new THREE.Group();
  if (isMicroN2) {
    // Tour ombilicale 22 m rouge/blanc du micro-lanceur N2
    const redMat = new THREE.MeshStandardMaterial({ color: 0xdc2626, roughness: 0.72 });
    const whiteMat = new THREE.MeshStandardMaterial({ color: 0xe2e8f0, roughness: 0.72 });
    for (let s = 0; s < 6; s += 1) {
      const seg = new THREE.Mesh(new THREE.BoxGeometry(2.6, 3.7, 2.6), s % 2 === 0 ? redMat : whiteMat);
      seg.position.set(-7.5, 1.85 + s * 3.7, 0);
      tower.add(seg);
    }
  } else {
    const tMesh = new THREE.Mesh(new THREE.BoxGeometry(5, 65, 5), new THREE.MeshStandardMaterial({ color: 0x334155, roughness: 0.85 }));
    tMesh.position.set(-14, 32.5, 0);
    tower.add(tMesh);
  }
  worldGroup.add(tower);

  const rocketGroup = new THREE.Group();
  const bodyMat = new THREE.MeshStandardMaterial({ color: 0xe8edf5, roughness: 0.45, metalness: 0.25 });
  const darkMat = new THREE.MeshStandardMaterial({ color: 0x1e293b, roughness: 0.5, metalness: 0.6 });
  const blueBandMat = new THREE.MeshStandardMaterial({ color: 0x0284c7, roughness: 0.35, metalness: 0.35 });
  const stack = new THREE.Group();
  stack.position.y = isMicroN2 ? -9.5 : -18;
  rocketGroup.add(stack);

  const upperStack = new THREE.Group();
  const gridFins = new THREE.Group();
  const gridFinMeshes: THREE.Mesh[] = [];
  const legPivots: THREE.Group[] = [];

  if (isMicroN2) {
    // Micro-lanceur générique N2 (19 m, Ø 1,6 m, LOX/CH4 mono-corps sans jambes ni grid fins)
    const tankLower = new THREE.Mesh(new THREE.CylinderGeometry(0.85, 0.85, 11.5, 24), bodyMat);
    tankLower.position.y = 6.5;
    stack.add(tankLower);
    const band1 = new THREE.Mesh(new THREE.CylinderGeometry(0.87, 0.87, 1.1, 24), blueBandMat);
    band1.position.y = 9.0;
    stack.add(band1);
    const avioBay = new THREE.Mesh(new THREE.CylinderGeometry(0.86, 0.86, 2.4, 24), darkMat);
    avioBay.position.y = 13.4;
    stack.add(avioBay);
    const fairingBase = new THREE.Mesh(new THREE.CylinderGeometry(0.92, 0.86, 1.4, 24), bodyMat);
    fairingBase.position.y = 15.3;
    upperStack.add(fairingBase);
    const fairingCone = new THREE.Mesh(new THREE.ConeGeometry(0.92, 3.8, 24), bodyMat);
    fairingCone.position.y = 17.9;
    upperStack.add(fairingCone);
    stack.add(upperStack);
  } else {
    // Falcon 9 Block 5 (70 m, Ø 3,7 m, interstage noir, 2e étage, grid fins & 4 jambes déployables)
    const core = new THREE.Mesh(new THREE.CylinderGeometry(1.85, 1.85, 36, 24), bodyMat);
    core.position.y = 18;
    stack.add(core);
    const interstage = new THREE.Mesh(new THREE.CylinderGeometry(1.88, 1.88, 5, 24), darkMat);
    interstage.position.y = 38.5;
    stack.add(interstage);

    const s2 = new THREE.Mesh(new THREE.CylinderGeometry(1.85, 1.85, 13, 24), bodyMat);
    s2.position.y = 47.5;
    upperStack.add(s2);
    const fBase = new THREE.Mesh(new THREE.CylinderGeometry(2.4, 1.88, 4, 24), bodyMat);
    fBase.position.y = 56;
    upperStack.add(fBase);
    const fCone = new THREE.Mesh(new THREE.ConeGeometry(2.4, 11, 24), bodyMat);
    fCone.position.y = 63.5;
    upperStack.add(fCone);
    stack.add(upperStack);

    for (let i = 0; i < 4; i += 1) {
      const a = (i * Math.PI) / 2;
      const fin = new THREE.Mesh(new THREE.BoxGeometry(1.6, 0.35, 1.15), darkMat);
      fin.position.set(Math.cos(a) * 2.55, 35.5, Math.sin(a) * 2.55);
      fin.rotation.y = -a;
      gridFins.add(fin);
      gridFinMeshes.push(fin);
    }
    stack.add(gridFins);

    for (let i = 0; i < 4; i += 1) {
      const a = (i * Math.PI) / 2 + Math.PI / 4;
      const holder = new THREE.Group();
      holder.position.set(Math.cos(a) * 1.9, 4.6, Math.sin(a) * 1.9);
      holder.rotation.y = -a;
      const hinge = new THREE.Group();
      const lg = new THREE.BoxGeometry(0.42, 7.0, 0.42);
      lg.translate(0, 3.5, 0);
      hinge.add(new THREE.Mesh(lg, darkMat));
      holder.add(hinge);
      stack.add(holder);
      legPivots.push(hinge);
    }
  }
  const setLegs = (f: number) => {
    const a = -Math.max(0, Math.min(1, f)) * 2.3;
    for (const h of legPivots) h.rotation.z = a;
  };

  const nozzlePivot = new THREE.Group();
  const nozzle = new THREE.Mesh(
    new THREE.ConeGeometry(isMicroN2 ? 0.55 : 1.2, isMicroN2 ? 1.3 : 2.4, 18, 1, true),
    darkMat,
  );
  nozzle.position.y = isMicroN2 ? -0.6 : -1.2;
  nozzlePivot.add(nozzle);

  // 6 leviers visuels de combustion (GLSL Mach diamonds + méduse P_AMB + vapeur sol/barge + lumière/halo + RCS diffus + cône Mach 1 + plasma)
  const combustionFx = new RocketCombustionVisuals({
    style: isMicroN2 ? 'methalox' : 'rp1-lox',
    vehicleScale: isMicroN2 ? 0.52 : 1.0,
    nozzleOffsetY: isMicroN2 ? -1.1 : -2.2,
    rcsY: isMicroN2 ? 15.5 : 37,
    rcsRadius: isMicroN2 ? 0.92 : 1.92,
    vaporConeY: isMicroN2 ? 17.5 : 42.0,
    bodyRadius: isMicroN2 ? 0.85 : 1.88,
  });
  nozzlePivot.add(combustionFx.nozzleFxGroup);
  stack.add(combustionFx.bodyFxGroup);
  worldGroup.add(combustionFx.groundParticles);
  stack.add(nozzlePivot);

  let lastCombustion: CombustionVisualInput = {
    dtS: 0.016,
    firing: false,
    throttle: 0,
    nEngines: isMicroN2 ? 1 : 9,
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

  // Balise d'attitude lisible à grande échelle (mode Traj > 380 m)
  const trajBeacon = new THREE.Group();
  const beaconCone = new THREE.Mesh(
    new THREE.ConeGeometry(0.9, 2.8, 12),
    new THREE.MeshBasicMaterial({ color: 0x38bdf8, fog: false, depthTest: false }),
  );
  beaconCone.position.y = 1.6;
  beaconCone.renderOrder = 6;
  trajBeacon.add(beaconCone);
  const beaconRing = new THREE.Mesh(
    new THREE.RingGeometry(1.4, 2.0, 24),
    new THREE.MeshBasicMaterial({ color: 0x22d3ee, side: THREE.DoubleSide, fog: false, depthTest: false }),
  );
  beaconRing.renderOrder = 6;
  trajBeacon.add(beaconRing);
  trajBeacon.visible = false;
  rocketGroup.add(trajBeacon);

  scene.add(rocketGroup);

  worldGroup.add(trajLine);
  worldGroup.add(trajPoints);
  worldGroup.add(groundTrackLine);

  // --- État de lecture ---
  let useCase: SimUseCase = 'ascent';
  let playing = false;
  let speed = 2.0;
  let rafId = 0;

  const kernel = new RocketKernel();
  let ascCtrl: GravityTurnController | null = null;
  let neuralAscCtrl: NeuralAscentController | null = null;
  const mixerCtrl = new ManualActuatorController({
    vehicle: veh.spec,
    betaMaxDeg: st.ascentParams.betaMaxDeg,
  });
  let pilotMode: PilotFlightMode = 'auto';
  let ascDone = false;
  let ascPts: THREE.Vector3[] = [];
  let ascMaxQ = 0;
  let activeSimMass = { m0Kg: veh.spec.mass.m0Kg, mDryKg: veh.spec.mass.mDryKg };
  let freeApproachStartPos = { eastM: 0, northM: 0 };
  const rotMat4 = new THREE.Matrix4();
  interface AscentSnapshot {
    t: number;
    state: Float64Array;
    diag: Float64Array;
    cBNed?: Float64Array;
  }
  let ascHistory: AscentSnapshot[] = [];
  let lastView = kernel.reset(
    veh.spec,
    {
      id: 'INIT',
      title: 'Init',
      initial: { latDeg: 28.608389, lonDeg: -80.604333, altM: 0, azimuthDeg: 90, pitchDeg: 90 },
      flags: { ...st.physicsFlags },
      propulsionMode: 'steady_only',
      dtInternalS: 0.02,
      prngSeed: 2026,
    },
    mixerCtrl,
    propSpec,
  );
  let fullRes: FullReturnResult | null = null;
  let fullIdx = 0;
  let hoverRes: LandingBurnResult | null = null;
  let hoverIdx = 0;

  const isKernelUseCase = () => useCase === 'ascent' || useCase === 'free_pad' || useCase === 'free_approach';

  const ffPanel = new FreeFlightPanel({
    container: q<HTMLDivElement>('sh-ff-root'),
    isMultiEngine: Boolean(retSpec),
    supportsGridFins: Boolean(retSpec),
    initialMode: 'auto',
    onModeChange: (m) => {
      pilotMode = m;
      mixerCtrl.setMode(m);
      q('sh-auto-reg-box').style.display = m === 'auto' ? 'block' : 'none';
      q('sh-panel-title').textContent = m === 'auto' ? tr('Réglage actif (depuis 2c)', 'Active setting (from 2c)') : tr('Vol libre · Actionneurs', 'Free flight · Actuators');
      const db = q('sh-dirty');
      if (m !== 'auto') {
        db.className = m === 'sas' ? 'badge ok' : 'badge warn';
        db.textContent = m === 'sas' ? tr('SAS AMORTI', 'SAS DAMPED') : tr('MANUEL PUR', 'PURE MANUAL');
        // Si on était sur un replay 2D précalculé, bascule immédiatement en vol libre 3D approche barge (prêt à jouer)
        if (!isKernelUseCase()) {
          useCase = 'free_approach';
          q<HTMLSelectElement>('sh-usecase').value = 'free_approach';
          startUseCase(false);
        } else {
          gridFins.visible = Boolean(retSpec) && mixerCtrl.getGroups().gridFins;
          q('sh-verdict').className = 'badge';
          q('sh-verdict').textContent = m === 'sas' ? tr('VOL LIBRE (SAS)', 'FREE FLIGHT (SAS)') : tr('VOL LIBRE (MANUEL)', 'FREE FLIGHT (MANUAL)');
        }
      } else {
        syncParamDropdown();
        if (useCase === 'free_pad' || useCase === 'free_approach') {
          useCase = 'ascent';
          q<HTMLSelectElement>('sh-usecase').value = 'ascent';
          startUseCase(false);
        }
      }
    },
    onStickChange: (s) => mixerCtrl.setStick(s),
    onGroupsChange: (g) => {
      mixerCtrl.setGroups(g);
      if (g.gridFins !== undefined && isKernelUseCase()) {
        gridFins.visible = Boolean(retSpec) && (useCase === 'free_approach' || g.gridFins);
      }
      if (g.legsDeployed !== undefined && isKernelUseCase()) {
        setLegs(g.legsDeployed ? 1 : 0);
      }
    },
    onLaunchFreeStart: (kind) => {
      useCase = kind;
      q<HTMLSelectElement>('sh-usecase').value = kind;
      startUseCase(false);
    },
  });

  const showToast = (html: string) => {
    const t = q('sh-toast');
    t.innerHTML = html;
    t.style.display = 'block';
  };

  const renderPhases = (list: readonly string[], cur: string) => {
    const idx = list.indexOf(cur);
    q('sh-phases').innerHTML = list
      .map((p, i) => `<span class="phase-pill ${i === idx ? 'active' : i < idx ? 'done' : ''}">${p}</span>`)
      .join('');
  };

  const updateAtt = (th: number, gm: number) => {
    q('sh-att-needle').setAttribute('transform', `rotate(${(th * RAD_TO_DEG).toFixed(2)})`);
    const gd = gm * RAD_TO_DEG * 3;
    q('sh-att-tvc').setAttribute('x2', (Math.sin((gd * Math.PI) / 180) * 14).toFixed(1));
    q('sh-att-tvc').setAttribute('y2', (24 + Math.cos((gd * Math.PI) / 180) * 14).toFixed(1));
  };

  const updateGates = (x: number, vz: number, vx: number, thDeg: number) => {
    if (!retSpec) return;
    const lim = retSpec.landingLimits;
    q('sg-x').className = `gate-led ${Math.abs(x) <= lim.bargeHalfWidthM ? 'ok' : 'err'}`;
    q('sg-vz').className = `gate-led ${Math.abs(vz) <= lim.vContactMaxMS ? 'ok' : 'err'}`;
    q('sg-vx').className = `gate-led ${Math.abs(vx) <= lim.vLatMaxMS ? 'ok' : 'err'}`;
    q('sg-th').className = `gate-led ${Math.abs(thDeg) <= lim.tiltContactMaxDeg ? 'ok' : 'err'}`;
  };

  const syncParamDropdown = () => {
    const dom = isKernelUseCase() ? 'ascent' : 'landing';
    const sets = getParamSetsForStudy(st, dom);
    const sel = q<HTMLSelectElement>('sh-param-sel');
    sel.innerHTML = sets.map((p) => `<option value="${p.id}">${p.label}</option>`).join('');
    const curId = dom === 'ascent' ? st.activeAscentParamId : st.activeLandingParamId;
    if (curId && sets.some((s) => s.id === curId)) sel.value = curId;
    const active = sets.find((s) => s.id === sel.value);
    q('sh-param-trace').innerHTML = active
      ? tr(`ID${NBSP}: <code class="mono">${active.id}</code> · <a class="trace-mini" href="../tracabilite/index.html?focus=${encodeURIComponent(active.id)}&lineageOnly=1">Traçabilité ↗</a>`, `ID: <code class="mono">${active.id}</code> · <a class="trace-mini" href="../tracabilite/index.html?focus=${encodeURIComponent(active.id)}&lineageOnly=1">Traceability ↗</a>`)
      : tr('Réglage courant non encore sauvegardé.', 'Current setting not yet saved.');
    const dirty = dom === 'ascent' ? st.ascentDirty : st.landingDirty;
    const db = q('sh-dirty');
    db.className = `badge ${dirty ? 'warn' : 'ok'}`;
    db.textContent = dirty ? tr('MODIFIÉ LIVE', 'MODIFIED LIVE') : tr('CHARGÉ', 'LOADED');
  };

  const syncLiveSliders = () => {
    q<HTMLInputElement>('sh-kp').value = String(st.ascentParams.kp);
    q<HTMLInputElement>('sh-kd').value = String(st.ascentParams.kd);
    q<HTMLInputElement>('sh-kick').value = String(st.ascentParams.kickDeg);
    q<HTMLInputElement>('sh-thr').value = String(Math.round(st.ascentParams.throttleMin * 100));
    q('sh-v-kp').textContent = st.ascentParams.kp.toFixed(2);
    q('sh-v-kd').textContent = st.ascentParams.kd.toFixed(2);
    q('sh-v-kick').textContent = st.ascentParams.kickDeg.toFixed(1);
    q('sh-v-thr').textContent = String(Math.round(st.ascentParams.throttleMin * 100));

    q<HTMLSelectElement>('sh-law').value = st.landingParams.guidanceLaw;
    q<HTMLInputElement>('sh-corr').value = String(st.landingParams.corridorFrac);
    q<HTMLInputElement>('sh-tilt').value = String(st.landingParams.maxTiltDeg);
    q<HTMLInputElement>('sh-gate').value = String(st.landingParams.gateAltM);
    q<HTMLInputElement>('sh-lead').value = String(st.landingParams.lateralLeadS);
    q('sh-v-corr').textContent = st.landingParams.corridorFrac.toFixed(2);
    q('sh-v-tilt').textContent = String(st.landingParams.maxTiltDeg);
    q('sh-v-gate').textContent = String(st.landingParams.gateAltM);
    q('sh-v-lead').textContent = st.landingParams.lateralLeadS.toFixed(1);
  };

  const baseOffsetY = isMicroN2 ? 9.5 : 18.0;

  const resetVisual = () => {
    ascDone = false;
    worldGroup.position.set(0, 0, 0);
    ocean.position.set(0, 0, 0);
    cloudGroup.position.set(0, 0, 0);
    cloudGroup.scale.setScalar(1);
    rocketGroup.position.set(0, baseOffsetY, 0);
    rocketGroup.quaternion.identity();
    nozzlePivot.rotation.set(0, 0, 0);
    combustionFx.resetParticles();
    lastCombustion = { ...lastCombustion, firing: false, throttle: 0, rcsLeft: 0, rcsRight: 0, rcsFront: 0, rcsBack: 0, mach: 0, heatFluxKWm2: 0 };
    combustionFx.update({ ...lastCombustion, animateParticles: false });
    for (const f of gridFinMeshes) f.rotation.x = 0;
    setLegs(0);
  };

  const apply3dAttitudeFromCBNed = (cBNed: Float64Array | undefined, fallbackPitchRad: number) => {
    if (cBNed && cBNed.length >= 9) {
      // Colonne X_local (+Z_B belly -> East), Y_local (+X_B nose -> Up), Z_local (+Y_B right -> South)
      // dans repère Three.js (East = +X, Up = +Y, South = +Z = -North) :
      rotMat4.set(
        cBNed[7]!, cBNed[1]!, cBNed[4]!, 0,
        -cBNed[8]!, -cBNed[2]!, -cBNed[5]!, 0,
        -cBNed[6]!, -cBNed[0]!, -cBNed[3]!, 0,
        0, 0, 0, 1,
      );
      rocketGroup.quaternion.setFromRotationMatrix(rotMat4);
    } else {
      rocketGroup.rotation.set(0, 0, -fallbackPitchRad);
    }
  };

  const renderAscent = (v: typeof lastView) => {
    const alt = Math.max(0, v.diag[DIAG_INDEX.ALT_M]!);
    const localEastM = (v.diag[DIAG_INDEX.LOCAL_EAST_M] ?? v.diag[DIAG_INDEX.DOWNRANGE_M]!) + freeApproachStartPos.eastM;
    const crossrangeM = (v.diag[DIAG_INDEX.CROSSRANGE_M] ?? 0) + freeApproachStartPos.northM;
    const vAir = v.diag[DIAG_INDEX.V_AIR_M_S]!;
    const mach = v.diag[DIAG_INDEX.MACH]!;
    const qDyn = v.diag[DIAG_INDEX.Q_DYN_PA]!;
    if (qDyn > ascMaxQ) ascMaxQ = qDyn;
    const thrust = v.diag[DIAG_INDEX.THRUST_N]!;
    const betaPitchRad = v.diag[DIAG_INDEX.BETA_PITCH_RAD]!;
    const betaYawRad = v.diag[DIAG_INDEX.BETA_YAW_RAD]!;
    const betaDeg = betaPitchRad * RAD_TO_DEG;
    const mass = v.state[STATE_INDEX.MASS]!;
    const vE = v.diag[DIAG_INDEX.V_NED_E]!;
    const vD = v.diag[DIAG_INDEX.V_NED_D]!;
    const thetaDeg = v.diag[DIAG_INDEX.THETA_DEG]!;
    const pitch = Number.isFinite(thetaDeg) ? (90.0 - thetaDeg) * DEG_TO_RAD : 0.0;

    // Échelle réelle 1:1 en mètres (1 unité Three.js = 1 m) avec origine flottante 3D centrée sur la fusée :
    rocketGroup.position.set(0, baseOffsetY, 0);
    apply3dAttitudeFromCBNed(v.cBNed, pitch);
    worldGroup.position.set(-localEastM, -alt, crossrangeM);
    ocean.position.set(0, -alt, 0);
    cloudGroup.scale.setScalar(8);
    cloudGroup.position.set(0, -alt, 0);

    nozzlePivot.rotation.set(betaYawRad * 2.2, 0, -betaPitchRad * 2.2);
    const thrFrac = thrust / propSpec.steadyState.thrustVacSsN;
    const isFiring = thrFrac > 0.02 && (playing || v.t > 0.01);

    // Retour visuel des groupes d'actionneurs (RCS N2 & Grid Fins) en mode Vol Libre
    const tel = mixerCtrl.getLastTelemetry();
    let rcsLeft = 0;
    let rcsRight = 0;
    let rcsFront = 0;
    let rcsBack = 0;
    if (pilotMode !== 'auto') {
      rcsLeft = tel.rcsPitchPct < -4 || tel.rcsRollPct < -4 ? Math.min(1, Math.max(Math.abs(tel.rcsPitchPct), Math.abs(tel.rcsRollPct)) / 50) : 0;
      rcsRight = tel.rcsPitchPct > 4 || tel.rcsRollPct > 4 ? Math.min(1, Math.max(Math.abs(tel.rcsPitchPct), Math.abs(tel.rcsRollPct)) / 50) : 0;
      rcsFront = tel.rcsYawPct > 4 ? Math.min(1, Math.abs(tel.rcsYawPct) / 50) : 0;
      rcsBack = tel.rcsYawPct < -4 ? Math.min(1, Math.abs(tel.rcsYawPct) / 50) : 0;
      if (gridFinMeshes.length === 4) {
        const gp = tel.gridFinPitchDeg * DEG_TO_RAD;
        const gy = tel.gridFinYawDeg * DEG_TO_RAD;
        const gr = tel.gridFinRollDeg * DEG_TO_RAD;
        gridFinMeshes[0]!.rotation.x = gp + gr;
        gridFinMeshes[2]!.rotation.x = -gp + gr;
        gridFinMeshes[1]!.rotation.x = gy + gr;
        gridFinMeshes[3]!.rotation.x = -gy + gr;
      }
      ffPanel.updateTelemetry(tel);
    }

    lastCombustion = {
      dtS: 0.016,
      firing: isFiring,
      throttle: thrFrac,
      nEngines: pilotMode !== 'auto' ? tel.activeEngines : isMicroN2 ? 1 : 9,
      pAmbPa: v.diag[DIAG_INDEX.P_AMB_PA]!,
      altM: alt,
      mach,
      qDynPa: qDyn,
      heatFluxKWm2: 0,
      isLanding: useCase === 'free_approach',
      groundOriginX: localEastM,
      groundOriginZ: -crossrangeM,
      rcsLeft,
      rcsRight,
      rcsFront,
      rcsBack,
    };
    combustionFx.update({ ...lastCombustion, animateParticles: playing });

    currentAltM = alt;
    scaleGuides.visible = true;
    if (viewCtrl.getScaleMode() === 'trajectory') {
      const span = Math.hypot(localEastM, alt, crossrangeM);
      camBaseDist = Math.max(isMicroN2 ? 120 : 220, span * 1.45);
      camTarget.set(-0.5 * localEastM, baseOffsetY - 0.5 * alt, 0.5 * crossrangeM);
    } else {
      camBaseDist = isMicroN2 ? 85 : useCase === 'free_approach' ? Math.max(95, Math.min(340, alt * 0.14 + 95)) : 165;
      camTarget.set(0, baseOffsetY + (isMicroN2 ? 4 : 16), 0);
    }
    trajBeacon.visible = viewCtrl.getScaleMode() === 'trajectory' && camBaseDist > 380;
    if (trajBeacon.visible) {
      trajBeacon.scale.setScalar(Math.max(1.0, camBaseDist * 0.014));
    }
    lastEarthSample = {
      eastM: localEastM,
      northM: crossrangeM,
      altM: alt,
      pitchRad: pitch,
      firing: isFiring,
      showBarge: useCase === 'free_approach',
      bargeEastM: 0,
      traceWorldPts: ascPts,
    };
    earthView.update(lastEarthSample, viewCtrl.getEarthCameraDistance());
    updateSky(alt);

    const sfId = mixerCtrl.getCurrentStateflow();
    const sfShort = FLIGHT_STATEFLOW_META[sfId].shortLabel;
    if (useCase === 'free_approach') {
      renderPhases(['ENTRY_AERO', 'LANDING', 'TOUCHDOWN'], sfShort === 'TOUCHDOWN' ? 'TOUCHDOWN' : sfShort === 'ENTRY_AERO' ? 'ENTRY_AERO' : 'LANDING');
      updateGates(Math.hypot(localEastM, crossrangeM), -vD, Math.hypot(vE, v.diag[DIAG_INDEX.V_NED_N]!), Math.abs(pitch * RAD_TO_DEG));
    } else if (useCase === 'free_pad') {
      renderPhases(['ON_PAD', 'TOWER_CLEAR', 'SUBSONIC', 'MAX_Q_TRANS', 'COAST_RCS', 'LANDING'], sfShort);
    } else {
      renderPhases(['TOWER_CLEAR', 'SUBSONIC', 'MAX_Q_TRANS', 'SUPERSONIC', 'COAST_RCS'], v.t >= tAscentEnd ? 'COAST_RCS' : sfShort);
    }
    const propPct = Math.max(0, Math.min(100, ((mass - activeSimMass.mDryKg) / Math.max(activeSimMass.m0Kg - activeSimMass.mDryKg, 1)) * 100));

    q('sh-clock').textContent = `T+${v.t.toFixed(1).padStart(5, '0')} s`;
    q('sh-alt').textContent = alt >= 1000 ? `${(alt / 1000).toFixed(2)} km` : `${alt.toFixed(0)} m`;
    q('sh-dr').textContent =
      useCase === 'free_approach'
        ? `X=${localEastM.toFixed(0)}m · Z=${(-crossrangeM).toFixed(0)}m`
        : `${(v.diag[DIAG_INDEX.DOWNRANGE_M]! / 1000).toFixed(2)} km (Z=${(-crossrangeM).toFixed(0)}m)`;
    q('sh-vair').textContent = `${vAir.toFixed(0)} m/s`;
    q('sh-vzvx').textContent = `${(-vD).toFixed(0)} / ${vE.toFixed(0)} m/s`;
    q('sh-machq').textContent = `M ${mach.toFixed(2)} · ${(qDyn / 1000).toFixed(1)} kPa`;
    const alphaDispDeg = alt < 5 && vAir < 5 ? 0 : v.diag[DIAG_INDEX.ALPHA_RAD]! * RAD_TO_DEG;
    const qAlphaDisp = alt < 5 && vAir < 5 ? 0 : v.diag[DIAG_INDEX.Q_ALPHA_PA_DEG]! / 1000;
    q('sh-qalpha').textContent = `${alphaDispDeg.toFixed(2)}° · ${qAlphaDisp.toFixed(1)} kPa·°`;
    q('sh-ex1-k').textContent = 'P_AMB';
    q('sh-ex1-v').textContent = `${(v.diag[DIAG_INDEX.P_AMB_PA]! / 1000).toFixed(2)} kPa`;
    q('sh-ex2-k').textContent = pilotMode === 'auto' ? tr('POS GÉO', 'GEO POS') : tr('ROULIS / LACET', 'ROLL / YAW');
    q('sh-ex2-v').textContent =
      pilotMode === 'auto'
        ? `${v.diag[DIAG_INDEX.LAT_DEG]!.toFixed(2)}°N ${Math.abs(v.diag[DIAG_INDEX.LON_DEG]!).toFixed(2)}°W`
        : `${(v.diag[DIAG_INDEX.ROLL_DEG] ?? 0).toFixed(1)}° · ${(v.diag[DIAG_INDEX.YAW_DEG] ?? 0).toFixed(1)}°`;
    q('sh-eng').textContent = pilotMode === 'auto' ? veh.shortName.toUpperCase() : `${tel.activeEngines}× ${pilotMode.toUpperCase()}`;
    q('sh-thrust').textContent = `${(thrust / 1000).toFixed(0)} kN · ${v.diag[DIAG_INDEX.TWR]!.toFixed(2)}`;
    q('sh-thr-bar').style.width = `${Math.min(100, thrFrac * 100).toFixed(0)}%`;
    q('sh-ng').textContent = `${v.diag[DIAG_INDEX.LOAD_FACTOR_G]!.toFixed(2)} g`;
    q('sh-prop').textContent = `${propPct.toFixed(0)}% · ${(mass / 1000).toFixed(1)} t`;
    q('sh-fuel-bar').style.width = `${propPct.toFixed(0)}%`;
    q('sh-pitch').textContent = `${(pitch * RAD_TO_DEG).toFixed(1)}° · ${(v.state[STATE_INDEX.OMEGA_Y]! * RAD_TO_DEG).toFixed(1)}°/s`;
    q('sh-tvc').textContent = `${betaDeg.toFixed(2)}° / ${(betaYawRad * RAD_TO_DEG).toFixed(2)}°`;
    q('sh-tvc-dot').style.left = `${50 + (betaDeg / 6) * 45}%`;
    const isNnActive = st.ascentParams.controlArchitecture === 'neural_mlp' && Boolean(neuralAscCtrl);
    q('sh-gnc-k').textContent =
      pilotMode !== 'auto'
        ? `${tr('MIXEUR', 'MIXER')} · ${sfShort}`
        : isNnActive
          ? `🧠 MLP · ${sfShort}`
          : st.ascentParams.stateflowEnabled !== false
            ? `SF · ${sfShort}`
            : 'MDOT / PD';
    q('sh-gnc-v').textContent =
      pilotMode !== 'auto'
        ? `TVC:${mixerCtrl.getGroups().tvc ? 'ON' : 'OFF'} RCS:${mixerCtrl.getGroups().rcs ? 'ON' : 'OFF'} GF:${mixerCtrl.getGroups().gridFins ? 'ON' : 'OFF'}`
        : isNnActive && neuralAscCtrl
          ? (() => {
              const nt = neuralAscCtrl.getTelemetry();
              const barsEl = root.querySelector('#sh-nn-bars');
              const eqEl = root.querySelector('#sh-nn-eq');
              if (eqEl) eqEl.textContent = `Kp≈${nt.eqKp.toFixed(1)} Kd≈${nt.eqKd.toFixed(1)}`;
              if (barsEl) {
                barsEl.innerHTML = nt.hiddenActivations
                  .map((a) => {
                    const pct = Math.max(12, Math.round(Math.abs(a) * 100));
                    const col = a >= 0 ? '#c084fc' : '#38bdf8';
                    return `<div style="height:${pct}%; background:${col}; border-radius:2px;" title="${a.toFixed(2)}"></div>`;
                  })
                  .join('');
              }
              return `${v.diag[DIAG_INDEX.MDOT_KG_S]!.toFixed(0)} kg/s · MLP`;
            })()
          : `${v.diag[DIAG_INDEX.MDOT_KG_S]!.toFixed(0)} kg/s · ${st.ascentParams.kp.toFixed(1)}/${st.ascentParams.kd.toFixed(1)}`;
    // Télémétrie physicien N3 (Packs A1, A2, B1, B2)
    q('sh-row-dv').style.display = 'flex';
    q('sh-row-orb').style.display = 'flex';
    q('sh-row-cgcp').style.display = 'flex';
    q('sh-row-flex').style.display = 'flex';
    const dvId = v.diag[DIAG_INDEX.DV_IDEAL_M_S] ?? 0;
    const dvGrav = v.diag[DIAG_INDEX.DV_GRAV_LOSS_M_S] ?? 0;
    const dvDrag = v.diag[DIAG_INDEX.DV_DRAG_LOSS_M_S] ?? 0;
    const dvStr = v.diag[DIAG_INDEX.DV_STEER_LOSS_M_S] ?? 0;
    q('sh-dv').textContent = `${dvId.toFixed(0)} · G${dvGrav.toFixed(0)} D${dvDrag.toFixed(0)} S${dvStr.toFixed(0)}`;
    const apoKm = v.diag[DIAG_INDEX.APOGEE_KM] ?? 0;
    const periKm = v.diag[DIAG_INDEX.PERIGEE_KM] ?? 0;
    const ecc = v.diag[DIAG_INDEX.ECCENTRICITY] ?? 0;
    q('sh-orb').textContent = `${apoKm.toFixed(1)} / ${periKm.toFixed(0)} km · e=${ecc.toFixed(2)}`;
    const smM = v.diag[DIAG_INDEX.STATIC_MARGIN_M] ?? 0;
    const muC = v.diag[DIAG_INDEX.CONTROL_AUTHORITY_RAD_S2] ?? 0;
    q('sh-cgcp').textContent = `SM ${smM >= 0 ? '+' : ''}${smM.toFixed(1)} m · μ=${muC.toFixed(2)}`;
    const tipMm = (v.diag[DIAG_INDEX.FLEX_TIP_DEFLECTION_M] ?? 0) * 1000;
    const slHz = v.diag[DIAG_INDEX.SLOSH_FREQ_HZ] ?? 0;
    const wSpd = v.diag[DIAG_INDEX.WIND_SPEED_M_S] ?? 0;
    q('sh-flex').textContent = `${tipMm.toFixed(1)}mm · ${slHz.toFixed(2)}Hz · ${wSpd.toFixed(0)}m/s`;
    q('sh-time-txt').textContent = `${v.t.toFixed(1)} s`;
    q<HTMLInputElement>('sh-timeline').value = String(Math.round(v.t));
    updateAtt(pitch, betaPitchRad);
  };

  const renderFull = (idx: number) => {
    const trc = fullRes?.fullTrace;
    if (!trc || trc.length === 0) return;
    const pt = trc[Math.max(0, Math.min(idx, trc.length - 1))]!;
    const zoom = pt.zM <= 3500;
    const vx = zoom ? pt.xRelM * 0.15 : pt.xRelM * 0.004;
    const vy = zoom ? (pt.zM / 3500) * 500 + 20.2 : 500 + (pt.zM - 3500) * 0.015 + 20.2;
    rocketGroup.position.set(vx, vy, 0);
    rocketGroup.rotation.set(0, 0, -pt.thetaLocalRad);
    nozzlePivot.rotation.set(0, 0, -pt.gimbalRad);
    const isFiringFull = pt.throttle > 0.01 && pt.nEngines > 0;
    lastCombustion = {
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
      groundOriginX: vx,
      groundOriginZ: 0,
      rcsLeft: pt.rcsSign > 0 ? 1 : 0,
      rcsRight: pt.rcsSign < 0 ? 1 : 0,
      rcsFront: 0,
      rcsBack: 0,
    };
    combustionFx.update({ ...lastCombustion, animateParticles: playing });
    setLegs(pt.zM < 250 ? 1 - pt.zM / 250 : 0);
    currentAltM = Math.max(0, pt.zM);
    scaleGuides.visible = false;
    if (viewCtrl.getScaleMode() === 'trajectory') {
      const span = Math.hypot(vx, vy);
      camBaseDist = Math.max(260, span * 1.45);
      camTarget.set(0.5 * vx, Math.max(20, 0.5 * vy), 0);
    } else {
      camBaseDist = zoom ? Math.max(65, Math.min(260, vy * 0.45 + 65)) : 120;
      camTarget.set(vx, vy, 0);
    }
    trajBeacon.visible = viewCtrl.getScaleMode() === 'trajectory' && camBaseDist > 380;
    if (trajBeacon.visible) {
      trajBeacon.scale.setScalar(Math.max(1.0, camBaseDist * 0.014));
    }
    const sBargeM = fullRes?.sBargeM ?? 582_000;
    lastEarthSample = {
      eastM: sBargeM + pt.xRelM,
      northM: 0,
      altM: Math.max(0, pt.zM),
      pitchRad: pt.thetaLocalRad,
      firing: isFiringFull,
      showBarge: true,
      bargeEastM: sBargeM,
      traceWorldPts: fullEarthPts,
    };
    earthView.update(lastEarthSample, viewCtrl.getEarthCameraDistance());
    updateSky(pt.zM);

    renderPhases(['MECO_SEP', 'FLIP', 'COAST', 'ENTRY_BURN', 'AERO_DESCENT', 'LANDING_BURN', 'TOUCHDOWN'], pt.phase === 'CUTOFF' ? 'TOUCHDOWN' : pt.phase);
    const thDeg = pt.thetaLocalRad * RAD_TO_DEG;
    const bDeg = pt.gimbalRad * RAD_TO_DEG;
    q('sh-clock').textContent = `T+${pt.t.toFixed(1).padStart(5, '0')} s`;
    q('sh-alt').textContent = pt.zM >= 2000 ? `${(pt.zM / 1000).toFixed(2)} km` : `${pt.zM.toFixed(0)} m`;
    q('sh-dr').textContent = Math.abs(pt.xRelM) >= 2000 ? `x = ${(pt.xRelM / 1000).toFixed(1)} km` : `x = ${pt.xRelM.toFixed(1)} m`;
    q('sh-vair').textContent = `${Math.hypot(pt.vdMS, pt.vrMS).toFixed(0)} m/s`;
    const fmtV = (x: number) => (Math.abs(x) >= 100 ? x.toFixed(0) : x.toFixed(1));
    q('sh-vzvx').textContent = `${fmtV(pt.vrMS)} / ${fmtV(pt.vdMS)} m/s`;
    q('sh-machq').textContent = `M ${pt.mach.toFixed(2)} · ${(pt.qDynPa / 1000).toFixed(1)} kPa`;
    q('sh-qalpha').textContent = `${tr('FLUX', 'FLUX')} ${pt.heatFluxKWm2.toFixed(0)} kW/m²`;
    q('sh-ex1-k').textContent = 'GRID FINS';
    q('sh-ex1-v').textContent = `${(pt.gridFinEff * 100).toFixed(0)}% · RCS ${pt.rcsSign !== 0 ? 'ON' : 'OFF'}`;
    q('sh-ex2-k').textContent = 'T-GO / K_MASS';
    q('sh-ex2-v').textContent = `${pt.vrMS < -1 && pt.tGoEstS < 600 ? `${pt.tGoEstS.toFixed(1)} s` : '---'} · ×${pt.kMass.toFixed(2)}`;
    q('sh-eng').textContent = `${pt.nEngines}× MERLIN`;
    q('sh-thrust').textContent = `${(pt.thrustN / 1000).toFixed(0)} kN · ${pt.twr.toFixed(2)}`;
    q('sh-thr-bar').style.width = `${Math.min(100, pt.throttle * 100).toFixed(0)}%`;
    q('sh-ng').textContent = `${pt.loadFactorG.toFixed(2)} g`;
    q('sh-prop').textContent = `${pt.propRemainingPct.toFixed(0)}% · ${(pt.massKg / 1000).toFixed(1)} t`;
    q('sh-fuel-bar').style.width = `${Math.max(0, Math.min(100, pt.propRemainingPct)).toFixed(0)}%`;
    q('sh-pitch').textContent = `${thDeg.toFixed(1)}° · ${(pt.omegaRadS * RAD_TO_DEG).toFixed(1)}°/s`;
    q('sh-tvc').textContent = `${bDeg.toFixed(2)}°`;
    q('sh-tvc-dot').style.left = `${50 + (bDeg / 5) * 45}%`;
    q('sh-gnc-k').textContent = tr('GUIDAGE', 'GUIDANCE');
    q('sh-gnc-v').textContent = st.landingParams.guidanceLaw;
    q('sh-row-dv').style.display = 'none';
    q('sh-row-orb').style.display = 'none';
    q('sh-row-cgcp').style.display = 'none';
    q('sh-row-flex').style.display = 'none';
    q('sh-time-txt').textContent = `${pt.t.toFixed(1)} s`;
    q<HTMLInputElement>('sh-timeline').value = String(idx);
    updateGates(pt.xRelM, pt.vrMS, pt.vdMS, thDeg);
    updateAtt(pt.thetaLocalRad, pt.gimbalRad);
  };

  const renderHover = (idx: number) => {
    const trc = hoverRes?.trace;
    if (!trc || trc.length === 0) return;
    const pt = trc[Math.max(0, Math.min(idx, trc.length - 1))]!;
    rocketGroup.position.set(pt.xM, pt.zM + 20.2, 0);
    rocketGroup.rotation.set(0, 0, -pt.thetaRad);
    nozzlePivot.rotation.set(0, 0, -pt.gimbalRad);
    const isFiringHover = pt.throttle > 0.01;
    lastCombustion = {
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
    combustionFx.update({ ...lastCombustion, animateParticles: playing });
    setLegs(pt.zM < 250 ? 1 - pt.zM / 250 : 0);
    currentAltM = Math.max(0, pt.zM);
    scaleGuides.visible = true;
    if (viewCtrl.getScaleMode() === 'trajectory') {
      const span = Math.hypot(pt.xM, pt.zM);
      camBaseDist = Math.max(220, span * 1.45);
      camTarget.set(0.5 * pt.xM, Math.max(18, 0.5 * pt.zM + 10), 0);
    } else {
      camBaseDist = Math.max(65, Math.min(480, pt.zM * 0.45 + 75));
      camTarget.set(pt.xM * 0.85, Math.max(18, pt.zM * 0.8 + 18), 0);
    }
    trajBeacon.visible = viewCtrl.getScaleMode() === 'trajectory' && camBaseDist > 380;
    if (trajBeacon.visible) {
      trajBeacon.scale.setScalar(Math.max(1.0, camBaseDist * 0.014));
    }
    lastEarthSample = {
      eastM: 582_000 + pt.xM,
      northM: 0,
      altM: Math.max(0, pt.zM),
      pitchRad: pt.thetaRad,
      firing: isFiringHover,
      showBarge: true,
      bargeEastM: 582_000,
      traceWorldPts: hoverEarthPts,
    };
    earthView.update(lastEarthSample, viewCtrl.getEarthCameraDistance());
    updateSky(pt.zM);

    renderPhases(['AERO_DESCENT', 'LANDING_BURN', 'TOUCHDOWN'], pt.zM <= 0.05 ? 'TOUCHDOWN' : pt.throttle > 0.01 ? 'LANDING_BURN' : 'AERO_DESCENT');
    const thDeg = pt.thetaRad * RAD_TO_DEG;
    const bDeg = pt.gimbalRad * RAD_TO_DEG;
    q('sh-clock').textContent = `T+${pt.t.toFixed(1).padStart(5, '0')} s`;
    q('sh-alt').textContent = `${pt.zM.toFixed(0)} m`;
    q('sh-dr').textContent = `x = ${pt.xM.toFixed(1)} m`;
    q('sh-vair').textContent = `${Math.hypot(pt.vxMS, pt.vzMS).toFixed(1)} m/s`;
    q('sh-vzvx').textContent = `${pt.vzMS.toFixed(1)} / ${pt.vxMS.toFixed(1)} m/s`;
    q('sh-machq').textContent = `M ${pt.mach.toFixed(2)} · ${(pt.qDynPa / 1000).toFixed(1)} kPa`;
    q('sh-qalpha').textContent = `T-GO ${pt.tGoEstS.toFixed(1)} s`;
    q('sh-ex1-k').textContent = 'K_MASS EST';
    q('sh-ex1-v').textContent = `×${pt.kMass.toFixed(3)}`;
    q('sh-ex2-k').textContent = tr('JAMBES', 'LEGS');
    q('sh-ex2-v').textContent = pt.zM < 250 ? tr('DÉPLOYÉES', 'DEPLOYED') : tr('REPLIÉES', 'STOWED');
    q('sh-eng').textContent = pt.throttle > 0.01 ? '1× MERLIN ON' : tr('MOTEUR OFF', 'ENGINE OFF');
    q('sh-thrust').textContent = `${(pt.thrustN / 1000).toFixed(0)} kN · ${pt.twr.toFixed(2)}`;
    q('sh-thr-bar').style.width = `${Math.min(100, pt.throttle * 100).toFixed(0)}%`;
    q('sh-ng').textContent = `${pt.loadFactorG.toFixed(2)} g`;
    q('sh-prop').textContent = `${pt.propRemainingPct.toFixed(0)}% · ${(pt.massKg / 1000).toFixed(1)} t`;
    q('sh-fuel-bar').style.width = `${Math.max(0, Math.min(100, pt.propRemainingPct)).toFixed(0)}%`;
    q('sh-pitch').textContent = `${thDeg.toFixed(1)}° · ${(pt.omegaRadS * RAD_TO_DEG).toFixed(1)}°/s`;
    q('sh-tvc').textContent = `${bDeg.toFixed(2)}°`;
    q('sh-tvc-dot').style.left = `${50 + (bDeg / 5) * 45}%`;
    q('sh-gnc-k').textContent = tr('GUIDAGE', 'GUIDANCE');
    q('sh-gnc-v').textContent = st.landingParams.guidanceLaw;
    q('sh-row-dv').style.display = 'none';
    q('sh-row-orb').style.display = 'none';
    q('sh-row-cgcp').style.display = 'none';
    q('sh-row-flex').style.display = 'none';
    q('sh-time-txt').textContent = `${pt.t.toFixed(1)} s`;
    q<HTMLInputElement>('sh-timeline').value = String(idx);
    updateGates(pt.xM, pt.vzMS, pt.vxMS, thDeg);
    updateAtt(pt.thetaRad, pt.gimbalRad);
  };

  const startUseCase = (autoPlay = true) => {
    resetVisual();
    playing = autoPlay;
    q('sh-play').textContent = playLabel(playing);
    q('sh-ret-scen').style.display = useCase === 'full_return' || useCase === 'hoverslam' ? 'block' : 'none';
    q('sh-grp-x0').style.display = useCase === 'hoverslam' ? 'flex' : 'none';
    q('sh-grp-merr').style.display = useCase === 'hoverslam' ? 'flex' : 'none';
    q('sh-live-ascent').style.display = isKernelUseCase() ? 'block' : 'none';
    q('sh-live-landing').style.display = !isKernelUseCase() ? 'block' : 'none';
    q('sh-gates').style.display = useCase === 'full_return' || useCase === 'hoverslam' || useCase === 'free_approach' ? 'grid' : 'none';
    syncParamDropdown();
    syncLiveSliders();
    const mcBtn = q<HTMLButtonElement>('sh-mc-run');
    mcBtn.title = mcTitle();
    mcBtn.textContent = isKernelUseCase() ? '🎲 Monte Carlo 3D' : tr('🎲 Monte Carlo barge', '🎲 Drone-ship Monte Carlo');

    if (isKernelUseCase()) {
      const isApproach = useCase === 'free_approach';
      const isFreePad = useCase === 'free_pad';
      if (isApproach || isFreePad) {
        if (pilotMode === 'auto') {
          pilotMode = 'sas';
          ffPanel.setMode('sas', false);
          mixerCtrl.setMode('sas');
        }
        q('sh-auto-reg-box').style.display = 'none';
        q('sh-panel-title').textContent = tr('Vol libre · Actionneurs', 'Free flight · Actuators');
        const db = q('sh-dirty');
        db.className = pilotMode === 'sas' ? 'badge ok' : 'badge warn';
        db.textContent = pilotMode === 'sas' ? tr('SAS AMORTI', 'SAS DAMPED') : tr('MANUEL PUR', 'PURE MANUAL');
      } else {
        if (pilotMode !== 'auto') {
          pilotMode = 'auto';
          ffPanel.setMode('auto', false);
          mixerCtrl.setMode('auto');
          q('sh-auto-reg-box').style.display = 'block';
          q('sh-panel-title').textContent = tr('Réglage actif (depuis 2c)', 'Active setting (from 2c)');
        }
      }

      upperStack.visible = !isApproach;
      gridFins.visible = Boolean(retSpec) && (isApproach || (pilotMode !== 'auto' && mixerCtrl.getGroups().gridFins));
      tower.visible = !isApproach;
      barge.visible = isApproach;
      freeApproachStartPos = isApproach ? { eastM: -120, northM: 40 } : { eastM: 0, northM: 0 };

      const useNeuralAsc = st.ascentParams.controlArchitecture === 'neural_mlp';
      q('sh-arch-pid').className = !useNeuralAsc ? 'primary' : '';
      q('sh-arch-mlp').className = useNeuralAsc ? 'primary' : '';
      q('sh-arch-pid').setAttribute('aria-pressed', String(!useNeuralAsc));
      q('sh-arch-mlp').setAttribute('aria-pressed', String(useNeuralAsc));
      q('sh-nn-mon').style.display = useNeuralAsc ? 'block' : 'none';

      if (useNeuralAsc) {
        const mlpSpec = resolveAscentMlpSpec(st.ascentParams.neuralMlp, {
          kp: st.ascentParams.kp,
          kd: st.ascentParams.kd,
          ki: st.ascentParams.ki ?? 0.08,
          betaMaxDeg: st.ascentParams.betaMaxDeg,
          notchF0Hz: st.ascentParams.notchF0Hz,
          notchZetaNum: st.ascentParams.notchZetaNum,
          notchZetaDen: st.ascentParams.notchZetaDen,
          throttleMin: st.ascentParams.throttleMin,
          qBucketStartPa: st.ascentParams.qBucketStartPa,
          qLimitPa: st.ascentParams.qLimitPa,
        });
        ascCtrl = null;
        neuralAscCtrl = new NeuralAscentController({
          mlpSpec,
          betaMaxDeg: st.ascentParams.betaMaxDeg,
          towerHeightM: veh.spec.pad.towerHeightM,
          kickDeg: st.ascentParams.kickDeg,
          kickDurationS: st.ascentParams.kickDurationS,
          azimuthDeg: 90,
          qBucketStartPa: st.ascentParams.qBucketStartPa,
          qLimitPa: st.ascentParams.qLimitPa,
          throttleMin: st.ascentParams.throttleMin,
          useNotch: st.ascentParams.useNotch,
          notchF0Hz: st.ascentParams.notchF0Hz,
          notchZetaNum: st.ascentParams.notchZetaNum,
          notchZetaDen: st.ascentParams.notchZetaDen,
          authorityGainScheduling: st.ascentParams.authorityGainScheduling !== false,
          // airRelativeGuidance retiré : NeuralAscentOptions ne le connaît pas, il était ignoré sans le dire (aucun effet sur le vol).
        });
        mixerCtrl.setAutoDelegate(neuralAscCtrl);
      } else {
        neuralAscCtrl = null;
        ascCtrl = new GravityTurnController({
          kp: st.ascentParams.kp,
          kd: st.ascentParams.kd,
          ki: st.ascentParams.ki ?? 0,
          integralLimitRad: st.ascentParams.integralLimitRad ?? 0.08,
          gainScheduleEnabled: Boolean(st.ascentParams.gainScheduleEnabled),
          gainSchedule: st.ascentParams.gainSchedule,
          stateflowEnabled: st.ascentParams.stateflowEnabled !== false,
          towerHeightM: veh.spec.pad.towerHeightM,
          authorityGainScheduling: st.ascentParams.authorityGainScheduling !== false,
          airRelativeGuidance: st.ascentParams.airRelativeGuidance,
          useNotch: st.ascentParams.useNotch,
          notchF0Hz: st.ascentParams.notchF0Hz,
          notchZetaNum: st.ascentParams.notchZetaNum,
          notchZetaDen: st.ascentParams.notchZetaDen,
          betaMaxDeg: st.ascentParams.betaMaxDeg,
          tKickS: st.ascentParams.tKickS,
          kickDeg: st.ascentParams.kickDeg,
          kickDurationS: st.ascentParams.kickDurationS,
          azimuthDeg: 90,
          qBucketStartPa: st.ascentParams.qBucketStartPa,
          qLimitPa: st.ascentParams.qLimitPa,
          throttleMin: st.ascentParams.throttleMin,
          tBucketEndS: st.ascentParams.tBucketEndS,
        });
        mixerCtrl.setAutoDelegate(ascCtrl);
      }
      if (isApproach) {
        mixerCtrl.setGroups({ tvc: true, rcs: true, gridFins: Boolean(retSpec), legsDeployed: false, engineCluster: 1 });
        mixerCtrl.setStick({ pitch: 0, yaw: 0, roll: 0, throttle: 0.65 });
        ffPanel.syncState(mixerCtrl.getGroups(), 0.65);
      } else if (isFreePad) {
        mixerCtrl.setGroups({ tvc: true, rcs: true, gridFins: Boolean(retSpec), legsDeployed: false, engineCluster: retSpec ? 9 : 1 });
        mixerCtrl.setStick({ pitch: 0, yaw: 0, roll: 0, throttle: 1.0 });
        ffPanel.syncState(mixerCtrl.getGroups(), 1.0);
      }

      // En approche barge, on utilise la masse du 1er étage seul (~32 t sur Falcon 9, ~3,8 t sur N2)
      const simVehicle = isApproach
        ? {
            ...veh.spec,
            mass: {
              m0Kg: retSpec ? retSpec.dryMassKg + 6_500 : veh.spec.mass.mDryKg + 1_400,
              mDryKg: retSpec ? retSpec.dryMassKg : veh.spec.mass.mDryKg,
            },
            inertia: {
              fullBodyKgM2: retSpec
                ? ([180_000, 4_500_000, 4_500_000] as [number, number, number])
                : veh.spec.inertia.dryBodyKgM2,
              dryBodyKgM2: retSpec
                ? ([140_000, 3_600_000, 3_600_000] as [number, number, number])
                : veh.spec.inertia.dryBodyKgM2,
            },
          }
        : veh.spec;

      activeSimMass = { m0Kg: simVehicle.mass.m0Kg, mDryKg: simVehicle.mass.mDryKg };
      const scen: ScenarioSpec = {
        id: isApproach ? 'ETUDE_2D_FREE_APPROACH' : isFreePad ? 'ETUDE_2D_FREE_PAD' : 'ETUDE_2D_ASCENT',
        title: st.label,
        initial: isApproach
          ? { latDeg: 28.608389, lonDeg: -80.604333, altM: 2_500, azimuthDeg: 90, pitchDeg: 87, vNed0: [-4, 14, 110] }
          : { latDeg: 28.608389, lonDeg: -80.604333, altM: 0, azimuthDeg: 90, pitchDeg: 90 },
        flags: { ...st.physicsFlags },
        propulsionMode: 'steady_only',
        dtInternalS: 0.02,
        prngSeed: 2026,
      };
      kernel.setWindField(
        st.physicsFlags.windAndDryden
          ? {
              meanSurfaceMS: 3.5,
              directionDeg: 0,
              shearExponent: 0.143,
              drydenSigmaMS: 1.0,
              drydenScaleLengthM: 200,
              seed: 2026,
              gustPeakMS: 6.0,
              gustStartS: 48.0,
              gustDurationS: 6.0,
              gustDirectionDeg: 0,
              jetStreamPeakMS: st.physicsFlags.cgCpMigration ? 24.0 : 0.0,
              jetStreamAltM: 12_000.0,
              jetStreamWidthM: 3_200.0,
              jetStreamDirDeg: 85.0,
              jetStreamVeerDegPerKm: 4.5,
            }
          : null,
      );
      lastView = kernel.reset(simVehicle, scen, mixerCtrl, propSpec);
      ascMaxQ = 0;
      ascPts = [new THREE.Vector3(freeApproachStartPos.eastM, isApproach ? 2_500 : 0, -freeApproachStartPos.northM)];
      ascHistory = [
        {
          t: lastView.t,
          state: new Float64Array(lastView.state),
          diag: new Float64Array(lastView.diag),
          cBNed: lastView.cBNed ? new Float64Array(lastView.cBNed) : undefined,
        },
      ];
      updateTrajectoryLines(ascPts);
      q<HTMLInputElement>('sh-timeline').max = String(tAscentEnd);
      q('sh-verdict').className = 'badge';
      q('sh-verdict').textContent = isApproach
        ? tr('APPROCHE BARGE VOL LIBRE', 'FREE-FLIGHT DRONE-SHIP APPROACH')
        : isFreePad
          ? tr('VOL LIBRE PAS DE TIR', 'FREE FLIGHT FROM PAD')
          : autoPlay
            ? tr('EN VOL 6-DOF', '6-DOF IN FLIGHT')
            : tr('PRÊT (T+0)', 'READY (T+0)');
      viewCtrl.resetOrbitForDistance(isMicroN2 ? 85 : 165);
      renderAscent(lastView);
    } else if (useCase === 'full_return' && retSpec) {
      if (pilotMode !== 'auto') {
        pilotMode = 'auto';
        ffPanel.setMode('auto', false);
        q('sh-auto-reg-box').style.display = 'block';
        q('sh-panel-title').textContent = tr('Réglage actif (depuis 2c)', 'Active setting (from 2c)');
      }
      upperStack.visible = false;
      gridFins.visible = true;
      tower.visible = false;
      barge.visible = true;
      const wind = Number(q<HTMLInputElement>('sh-wind').value);
      q('sh-v-wind').textContent = String(wind);
      fullRes = simulateFullReturn(
        retSpec,
        createLandingGuidanceFromParams(st.landingParams),
        {
          windHorizontalMS: wind,
          recordFullTrace: true,
          traceStride: 18,
          enableRetroScreening: st.returnPhysicsFlags.enableRetroScreening,
          enableGridFinTransonicLoss: st.returnPhysicsFlags.enableGridFinTransonicLoss,
          enableMassEstimator: st.returnPhysicsFlags.enableMassEstimator,
        },
        nominalF9ReturnRef,
      );
      fullIdx = 0;
      q<HTMLInputElement>('sh-timeline').max = String(Math.max((fullRes.fullTrace?.length ?? 1) - 1, 1));
      q('sh-verdict').className = `badge ${fullRes.outcome === 'pose' ? 'ok' : 'err'}`;
      q('sh-verdict').textContent = `${outcomeLabel(fullRes.outcome)} | x=${fullRes.xContactM.toFixed(1)}m`;
      const sBargeM = fullRes.sBargeM;
      fullEarthPts = (fullRes.fullTrace ?? []).map(
        (p) => new THREE.Vector3(sBargeM + p.xRelM, Math.max(0, p.zM), 0),
      );
      updateTrajectoryLines(
        (fullRes.fullTrace ?? []).map(
          (p) =>
            new THREE.Vector3(
              p.zM > 3500 ? p.xRelM * 0.004 : p.xRelM * 0.15,
              (p.zM > 3500 ? 500 + (p.zM - 3500) * 0.015 : (p.zM / 3500) * 500) + 2.2,
              0,
            ),
        ),
      );
      renderFull(0);
    } else if (useCase === 'hoverslam' && retSpec) {
      if (pilotMode !== 'auto') {
        pilotMode = 'auto';
        ffPanel.setMode('auto', false);
        q('sh-auto-reg-box').style.display = 'block';
        q('sh-panel-title').textContent = tr('Réglage actif (depuis 2c)', 'Active setting (from 2c)');
      }
      upperStack.visible = false;
      gridFins.visible = true;
      tower.visible = false;
      barge.visible = true;
      const x0 = Number(q<HTMLInputElement>('sh-x0').value);
      const wind = Number(q<HTMLInputElement>('sh-wind').value);
      const merr = Number(q<HTMLInputElement>('sh-merr').value) / 100;
      q('sh-v-x0').textContent = String(x0);
      q('sh-v-wind').textContent = String(wind);
      q('sh-v-merr').textContent = String(Math.round(merr * 100));
      hoverRes = simulateLandingBurn(retSpec, createLandingGuidanceFromParams(st.landingParams), {
        x0M: x0,
        windHorizontalMS: wind,
        massErrorFrac: merr,
        enableMassEstimator: st.returnPhysicsFlags.enableMassEstimator,
        recordTrace: true,
        traceStride: 4,
      });
      hoverIdx = 0;
      q<HTMLInputElement>('sh-timeline').max = String(Math.max((hoverRes.trace?.length ?? 1) - 1, 1));
      q('sh-verdict').className = `badge ${hoverRes.outcome === 'pose' ? 'ok' : 'err'}`;
      q('sh-verdict').textContent = `${outcomeLabel(hoverRes.outcome)} | x=${hoverRes.xContactM.toFixed(1)}m`;
      hoverEarthPts = (hoverRes.trace ?? []).map(
        (p) => new THREE.Vector3(582_000 + p.xM, Math.max(0, p.zM), 0),
      );
      updateTrajectoryLines((hoverRes.trace ?? []).map((p) => new THREE.Vector3(p.xM, p.zM + 2.2, 0)));
      renderHover(0);
    }
  };

  // --- Événements ---
  q<HTMLSelectElement>('sh-usecase').addEventListener('change', (ev) => {
    useCase = (ev.target as HTMLSelectElement).value as SimUseCase;
    startUseCase(false);
  });
  q('sh-play').addEventListener('click', () => {
    if (!playing) {
      if (isKernelUseCase() && ascDone) startUseCase(true);
      else if (useCase === 'full_return' && fullRes?.fullTrace && fullIdx >= fullRes.fullTrace.length - 1) {
        fullIdx = 0;
        playing = true;
      } else if (useCase === 'hoverslam' && hoverRes?.trace && hoverIdx >= hoverRes.trace.length - 1) {
        hoverIdx = 0;
        playing = true;
      } else {
        playing = true;
        if (isKernelUseCase() && !ascDone) {
          q('sh-verdict').className = 'badge';
          q('sh-verdict').textContent = pilotMode === 'auto' ? tr('EN VOL 6-DOF', '6-DOF IN FLIGHT') : tr(`VOL LIBRE (${pilotMode.toUpperCase()})`, `FREE FLIGHT (${pilotMode.toUpperCase()})`);
        }
      }
    } else {
      playing = false;
    }
    q('sh-play').textContent = playLabel(playing);
  });
  q('sh-stop').addEventListener('click', () => startUseCase(false));
  q('sh-replay').addEventListener('click', () => startUseCase(true));

  q('sh-arch-pid').addEventListener('click', () => {
    st.ascentParams = {
      ...st.ascentParams,
      controlArchitecture: st.ascentParams.gainScheduleEnabled ? 'pid_scheduled_notch' : 'pd_notch',
    };
    startUseCase(playing);
  });
  q('sh-arch-mlp').addEventListener('click', () => {
    const mlp = resolveAscentMlpSpec(st.ascentParams.neuralMlp, {
      kp: st.ascentParams.kp,
      kd: st.ascentParams.kd,
      ki: st.ascentParams.ki ?? 0.08,
      betaMaxDeg: st.ascentParams.betaMaxDeg,
      notchF0Hz: st.ascentParams.notchF0Hz,
      notchZetaNum: st.ascentParams.notchZetaNum,
      notchZetaDen: st.ascentParams.notchZetaDen,
      throttleMin: st.ascentParams.throttleMin,
      qBucketStartPa: st.ascentParams.qBucketStartPa,
      qLimitPa: st.ascentParams.qLimitPa,
    });
    st.ascentParams = {
      ...st.ascentParams,
      controlArchitecture: 'neural_mlp',
      stateflowEnabled: true,
      neuralMlp: mlp,
    };
    startUseCase(playing);
  });

  // Pack C : Faisceau Monte Carlo 3D dispersé (ascension sur Terre 3D ou dispersion 3σ barge ASDS)
  q('sh-mc-run').addEventListener('click', () => {
    const mcBox = q('sh-mc-box');
    mcBox.style.display = 'block';
    if (isKernelUseCase()) {
      const rep = runAscentMonteCarlo3D(veh.spec, propSpec, st.physicsFlags, st.ascentParams, {
        nRuns: 16,
        seed: 2026,
      });
      earthView.setMonteCarloTrajectories(rep.runs);
      viewCtrl.setMode('earth');
      mcBox.innerHTML = `
        <div style="display:flex; justify-content:space-between; align-items:center; gap:0.4rem;">
          <strong>${tr(`🎲 Monte Carlo 3D (${rep.nRuns} tirs LHS · graine ${rep.seed})`, `🎲 3D Monte Carlo (${rep.nRuns} LHS runs · seed ${rep.seed})`)}</strong>
          <button id="sh-mc-clear" style="font-size:0.68rem; padding:0.12rem 0.4rem;">${tr('Effacer', 'Clear')}</button>
        </div>
        <div>${tr(`Apogée${NBSP}:`, 'Apogee:')} <strong>${rep.meanApogeeKm.toFixed(1)} ± ${rep.threeSigmaApogeeKm.toFixed(1)} km</strong> (3σ)</div>
        <div>${tr(`Altitude en fin de fenêtre Monte Carlo${NBSP}:`, 'Altitude at end of the Monte Carlo window:')} <strong>${rep.meanFinalAltKm.toFixed(1)} ± ${rep.threeSigmaFinalAltKm.toFixed(1)} km</strong> · ${tr(`Portée${NBSP}:`, 'Downrange:')} <strong>${rep.meanDownrangeKm.toFixed(1)} ± ${rep.threeSigmaDownrangeKm.toFixed(1)} km</strong></div>
        <div>${tr(`Pire q·α${NBSP}:`, 'Worst q·α:')} <strong>${(rep.worstMaxQAlphaPaDeg / 1000).toFixed(1)} kPa·°</strong> · ${tr('Faisceau affiché sur 🌍 Terre.', 'Bundle shown on 🌍 Earth.')}</div>
      `;
      root.querySelector('#sh-mc-clear')?.addEventListener('click', () => {
        earthView.setMonteCarloTrajectories(null);
        mcBox.style.display = 'none';
      });
    } else if (retSpec) {
      const rep = runLandingMonteCarloBarge(retSpec, st.returnPhysicsFlags, st.landingParams, {
        nRuns: 20,
        seed: 2026,
      });
      mcBox.innerHTML = `
        <div style="display:flex; justify-content:space-between; align-items:center; gap:0.4rem;">
          <strong>${tr(`🎲 Monte Carlo Barge ASDS (${rep.nRuns} tirs LHS)`, `🎲 ASDS Drone-ship Monte Carlo (${rep.nRuns} LHS runs)`)}</strong>
          <button id="sh-mc-clear" style="font-size:0.68rem; padding:0.12rem 0.4rem;">${tr('Fermer', 'Close')}</button>
        </div>
        <div>${tr(`Posés réussis${NBSP}:`, 'Successful landings:')} <strong>${rep.successCount}/${rep.nRuns} (${Math.round(rep.successRate * 100)}${tr(`${NBSP}%`, '%')})</strong> · ${tr('Barge', 'Drone ship')} ±${rep.bargeHalfWidthM} m</div>
        <div>${tr(`Dispersion latérale${NBSP}:`, 'Lateral dispersion:')} <strong>x̄ = ${rep.meanXM.toFixed(2)} m · 3σ = ±${rep.threeSigmaXM.toFixed(2)} m</strong></div>
      `;
      root.querySelector('#sh-mc-clear')?.addEventListener('click', () => {
        mcBox.style.display = 'none';
      });
    }
  });

  q<HTMLInputElement>('sh-timeline').addEventListener('input', () => {
    const val = Number(q<HTMLInputElement>('sh-timeline').value);
    if (isKernelUseCase() && ascHistory.length > 0) {
      playing = false;
      q('sh-play').textContent = playLabel(false);
      let best = ascHistory[0]!;
      for (const snap of ascHistory) {
        if (Math.abs(snap.t - val) < Math.abs(best.t - val)) best = snap;
      }
      renderAscent({ ...lastView, t: best.t, state: best.state, diag: best.diag, cBNed: best.cBNed });
    } else if (useCase === 'full_return' && fullRes?.fullTrace) {
      playing = false;
      q('sh-play').textContent = playLabel(false);
      fullIdx = val;
      renderFull(fullIdx);
    } else if (useCase === 'hoverslam' && hoverRes?.trace) {
      playing = false;
      q('sh-play').textContent = playLabel(false);
      hoverIdx = val;
      renderHover(hoverIdx);
    }
  });

  root.querySelectorAll<HTMLButtonElement>('#sh-speeds button').forEach((b) => {
    b.addEventListener('click', () => {
      speed = Number(b.dataset.spd ?? '2');
      root.querySelectorAll('#sh-speeds button').forEach((x) => { x.classList.remove('active'); x.setAttribute('aria-pressed', 'false'); });
      b.classList.add('active');
      b.setAttribute('aria-pressed', 'true');
    });
  });

  ['sh-x0', 'sh-wind', 'sh-merr'].forEach((id) => {
    q(id).addEventListener('input', () => startUseCase(playing));
  });

  q<HTMLSelectElement>('sh-param-sel').addEventListener('change', (ev) => {
    const id = (ev.target as HTMLSelectElement).value;
    const node = st.artifacts.find((a) => a.id === id);
    if (!node?.params) return;
    if (node.params.domain === 'ascent') {
      const prevArch = st.ascentParams.controlArchitecture;
      st.activeAscentParamId = node.id;
      st.ascentParams = { ...node.params, distributedAeroFlex: st.physicsFlags.distributedAeroFlex };
      st.ascentDirty = false;
      if (st.ascentParams.controlArchitecture === 'neural_mlp' || prevArch === 'neural_mlp') {
        startUseCase(playing);
      } else {
        ascCtrl?.updateOptions({
          kp: st.ascentParams.kp,
          kd: st.ascentParams.kd,
          ki: st.ascentParams.ki ?? 0,
          gainScheduleEnabled: Boolean(st.ascentParams.gainScheduleEnabled),
          gainSchedule: st.ascentParams.gainSchedule,
          stateflowEnabled: st.ascentParams.stateflowEnabled !== false,
          betaMaxDeg: st.ascentParams.betaMaxDeg,
          kickDeg: st.ascentParams.kickDeg,
          throttleMin: st.ascentParams.throttleMin,
        });
      }
    } else {
      st.activeLandingParamId = node.id;
      st.landingParams = { ...node.params };
      st.landingDirty = false;
      startUseCase(true);
    }
    syncParamDropdown();
    syncLiveSliders();
  });

  const checkAscentDirty = () => {
    const saved = st.artifacts.find((a) => a.id === st.activeAscentParamId)?.params;
    if (!saved || saved.domain !== 'ascent') return true;
    return (
      Math.abs(st.ascentParams.kp - saved.kp) > 1e-3 ||
      Math.abs(st.ascentParams.kd - saved.kd) > 1e-3 ||
      Math.abs(st.ascentParams.kickDeg - saved.kickDeg) > 1e-3 ||
      Math.abs(st.ascentParams.throttleMin - saved.throttleMin) > 1e-3
    );
  };
  const checkLandingDirty = () => {
    const saved = st.artifacts.find((a) => a.id === st.activeLandingParamId)?.params;
    if (!saved || saved.domain !== 'landing') return true;
    return (
      st.landingParams.guidanceLaw !== saved.guidanceLaw ||
      Math.abs(st.landingParams.corridorFrac - saved.corridorFrac) > 1e-3 ||
      Math.abs(st.landingParams.maxTiltDeg - saved.maxTiltDeg) > 1e-3 ||
      Math.abs(st.landingParams.gateAltM - saved.gateAltM) > 1e-3 ||
      Math.abs(st.landingParams.lateralLeadS - saved.lateralLeadS) > 1e-3
    );
  };

  // Live ascent edits -> effet dès la frame suivante !
  ['sh-kp', 'sh-kd', 'sh-kick', 'sh-thr'].forEach((id) => {
    q(id).addEventListener('input', () => {
      st.ascentParams = {
        ...st.ascentParams,
        kp: Number(q<HTMLInputElement>('sh-kp').value),
        kd: Number(q<HTMLInputElement>('sh-kd').value),
        kickDeg: Number(q<HTMLInputElement>('sh-kick').value),
        throttleMin: Number(q<HTMLInputElement>('sh-thr').value) / 100,
      };
      ascCtrl?.updateOptions({
        kp: st.ascentParams.kp,
        kd: st.ascentParams.kd,
        ki: st.ascentParams.ki ?? 0,
        gainScheduleEnabled: Boolean(st.ascentParams.gainScheduleEnabled),
        gainSchedule: st.ascentParams.gainSchedule,
        betaMaxDeg: st.ascentParams.betaMaxDeg,
        kickDeg: st.ascentParams.kickDeg,
        throttleMin: st.ascentParams.throttleMin,
      });
      // Mode réseau de neurones : seuls le pitchover et le plancher de poussée restent réglables à chaud
      neuralAscCtrl?.updateOptions({
        kickDeg: st.ascentParams.kickDeg,
        throttleMin: st.ascentParams.throttleMin,
      });
      st.ascentDirty = checkAscentDirty();
      syncParamDropdown();
      syncLiveSliders();
    });
  });

  // Live landing edits -> recalcul immédiat !
  ['sh-law', 'sh-corr', 'sh-tilt', 'sh-gate', 'sh-lead'].forEach((id) => {
    q(id).addEventListener('input', () => {
      st.landingParams = {
        ...st.landingParams,
        guidanceLaw: q<HTMLSelectElement>('sh-law').value as LandingRegulatorParams['guidanceLaw'],
        corridorFrac: Number(q<HTMLInputElement>('sh-corr').value),
        maxTiltDeg: Number(q<HTMLInputElement>('sh-tilt').value),
        gateAltM: Number(q<HTMLInputElement>('sh-gate').value),
        lateralLeadS: Number(q<HTMLInputElement>('sh-lead').value),
      };
      st.landingDirty = checkLandingDirty();
      startUseCase(true);
    });
  });

  q('sh-save-rev').addEventListener('click', async () => {
    if (!st.studyId) await persistStudyCase(st);
    let node: ArtifactNode;
    if (useCase === 'ascent') {
      const parentId = st.activeAscentParamId ?? st.studyId ?? st.vehicleId;
      node = createLiveParamSetArtifact(
        parentId,
        st.vehicleId,
        tr(`Ascension live (kp=${st.ascentParams.kp.toFixed(2)}, kd=${st.ascentParams.kd.toFixed(2)})`, `Live ascent (kp=${st.ascentParams.kp.toFixed(2)}, kd=${st.ascentParams.kd.toFixed(2)})`),
        { ...st.ascentParams },
        { kp: st.ascentParams.kp, kd: st.ascentParams.kd, kickDeg: st.ascentParams.kickDeg },
        'pass',
      );
      st.activeAscentParamId = node.id;
      st.ascentDirty = false;
    } else {
      const parentId = st.activeLandingParamId ?? st.studyId ?? st.vehicleId;
      node = createLiveParamSetArtifact(
        parentId,
        st.vehicleId,
        tr(`Retour live (${st.landingParams.guidanceLaw}, gate=${st.landingParams.gateAltM}m)`, `Live return (${st.landingParams.guidanceLaw}, gate=${st.landingParams.gateAltM}m)`),
        { ...st.landingParams },
        { guidanceLaw: st.landingParams.guidanceLaw, gateAltM: st.landingParams.gateAltM, maxTiltDeg: st.landingParams.maxTiltDeg },
        'pass',
      );
      st.activeLandingParamId = node.id;
      st.landingDirty = false;
    }
    await saveArtifacts([node]);
    await reloadArtifactsIntoState(st);
    syncParamDropdown();
    onMetaUpdated();
    showToast(tr(`Révision sauvegardée${NBSP}: <strong>${node.id}</strong> · <a href="../tracabilite/index.html?focus=${encodeURIComponent(node.id)}&lineageOnly=1">DAG ↗</a>`, `Revision saved: <strong>${node.id}</strong> · <a href="../tracabilite/index.html?focus=${encodeURIComponent(node.id)}&lineageOnly=1">DAG ↗</a>`));
  });

  q('sh-save-run').addEventListener('click', async () => {
    if (!st.studyId) await persistStudyCase(st);
    let runNode: ArtifactNode;
    if (isKernelUseCase()) {
      const altKm = Number((lastView.diag[DIAG_INDEX.ALT_M]! / 1000).toFixed(2));
      runNode = createSimRunArtifact(
        st.activeAscentParamId ?? st.studyId ?? st.vehicleId,
        st.vehicleId,
        tr(`Run ${useCase === 'ascent' ? 'Ascension' : 'Vol libre'} ${veh.shortName} (t=${lastView.t.toFixed(0)}s, h=${altKm}km)`, `Run ${useCase === 'ascent' ? 'Ascent' : 'Free flight'} ${veh.shortName} (t=${lastView.t.toFixed(0)}s, h=${altKm}km)`),
        { useCase, pilotMode, tS: Number(lastView.t.toFixed(1)), d1: st.physicsFlags.distributedAeroFlex },
        { altKm, maxQkPa: Number((ascMaxQ / 1000).toFixed(1)), mach: Number(lastView.diag[DIAG_INDEX.MACH]!.toFixed(2)) },
        altKm > 5 || useCase === 'free_approach' ? 'pass' : 'warn',
        st.studyId ?? undefined,
      );
    } else if (useCase === 'full_return' && fullRes) {
      runNode = createSimRunArtifact(
        st.activeLandingParamId ?? st.studyId ?? st.vehicleId,
        st.vehicleId,
        tr(`Run Retour 180° (${outcomeLabel(fullRes.outcome)}, x=${fullRes.xContactM.toFixed(1)}m)`, `Run 180° Return (${outcomeLabel(fullRes.outcome)}, x=${fullRes.xContactM.toFixed(1)}m)`),
        { useCase, windMS: Number(q<HTMLInputElement>('sh-wind').value), retro: st.returnPhysicsFlags.enableRetroScreening },
        { outcome: fullRes.outcome, xContactM: Number(fullRes.xContactM.toFixed(2)), vContactMS: Number(fullRes.vContactMS.toFixed(2)) },
        fullRes.outcome === 'pose' ? 'pass' : 'fail',
        st.studyId ?? undefined,
      );
    } else if (hoverRes) {
      runNode = createSimRunArtifact(
        st.activeLandingParamId ?? st.studyId ?? st.vehicleId,
        st.vehicleId,
        `Run Hoverslam (${outcomeLabel(hoverRes.outcome)}, x=${hoverRes.xContactM.toFixed(1)}m)`,
        { useCase, x0M: Number(q<HTMLInputElement>('sh-x0').value), windMS: Number(q<HTMLInputElement>('sh-wind').value) },
        { outcome: hoverRes.outcome, xContactM: Number(hoverRes.xContactM.toFixed(2)), vContactMS: Number(hoverRes.vContactMS.toFixed(2)) },
        hoverRes.outcome === 'pose' ? 'pass' : 'fail',
        st.studyId ?? undefined,
      );
    } else {
      return;
    }
    await saveArtifacts([runNode]);
    await reloadArtifactsIntoState(st);
    onMetaUpdated();
    showToast(tr(`Run tracé enregistré${NBSP}: <strong>${runNode.id}</strong> · <a href="../tracabilite/index.html?focus=${encodeURIComponent(runNode.id)}&lineageOnly=1">DAG ↗</a>`, `Traced run saved: <strong>${runNode.id}</strong> · <a href="../tracabilite/index.html?focus=${encodeURIComponent(runNode.id)}&lineageOnly=1">DAG ↗</a>`));
  });

  const onResize = () => {
    viewCtrl.resize();
  };
  window.addEventListener('resize', onResize);

  const loop = () => {
    rafId = requestAnimationFrame(loop);
    if (playing) {
      if (isKernelUseCase() && !ascDone) {
        const dtPlay = pilotMode !== 'auto' ? 0.016 * Math.min(speed, 2.0) : 0.02 * speed;
        lastView = kernel.step_frame(dtPlay);
        const alt = Math.max(0, lastView.diag[DIAG_INDEX.ALT_M]!);
        const localEastM = (lastView.diag[DIAG_INDEX.LOCAL_EAST_M] ?? lastView.diag[DIAG_INDEX.DOWNRANGE_M]!) + freeApproachStartPos.eastM;
        const crossrangeM = (lastView.diag[DIAG_INDEX.CROSSRANGE_M] ?? 0) + freeApproachStartPos.northM;
        const thDeg = lastView.diag[DIAG_INDEX.THETA_DEG]!;
        const pRad = Number.isFinite(thDeg) ? (90.0 - thDeg) * DEG_TO_RAD : 0.0;
        const nozX = localEastM - Math.sin(pRad) * baseOffsetY;
        const nozY = alt + baseOffsetY - Math.cos(pRad) * baseOffsetY;
        ascPts.push(new THREE.Vector3(nozX, Math.max(0, nozY), -crossrangeM));
        if (ascHistory.length === 0 || lastView.t - ascHistory[ascHistory.length - 1]!.t >= 0.45) {
          ascHistory.push({
            t: lastView.t,
            state: new Float64Array(lastView.state),
            diag: new Float64Array(lastView.diag),
            cBNed: lastView.cBNed ? new Float64Array(lastView.cBNed) : undefined,
          });
        }
        updateTrajectoryLines(ascPts);
        renderAscent(lastView);
        const vDown = lastView.diag[DIAG_INDEX.V_NED_D]!;
        if ((useCase === 'free_approach' || useCase === 'free_pad') && lastView.t > 1.0 && lastView.diag[DIAG_INDEX.ALT_M]! <= 0.2 && vDown > 0.2) {
          ascDone = true;
          playing = false;
          q('sh-play').textContent = playLabel(false);
          const vLat = Math.hypot(lastView.diag[DIAG_INDEX.V_NED_E]!, lastView.diag[DIAG_INDEX.V_NED_N]!);
          const distBarge = Math.hypot(localEastM, crossrangeM);
          const tiltDeg = Math.abs(pRad * RAD_TO_DEG);
          const posed = vDown <= 4.0 && vLat <= 2.5 && tiltDeg <= 8.0 && (useCase !== 'free_approach' || distBarge <= 25.0);
          q('sh-verdict').className = `badge ${posed ? 'ok' : 'err'}`;
          q('sh-verdict').textContent = posed
            ? tr(`POSÉ${NBSP}! (vz=${vDown.toFixed(1)} m/s, d=${distBarge.toFixed(1)} m)`, `LANDED! (vz=${vDown.toFixed(1)} m/s, d=${distBarge.toFixed(1)} m)`)
            : vDown > 4.0
              ? tr(`IMPACT (vz=${vDown.toFixed(1)} m/s)`, `IMPACT (vz=${vDown.toFixed(1)} m/s)`)
              : distBarge > 25.0 && useCase === 'free_approach'
                ? tr(`HORS BARGE (d=${distBarge.toFixed(0)} m)`, `OFF DRONE SHIP (d=${distBarge.toFixed(0)} m)`)
                : tr(`BASCULÉ (${tiltDeg.toFixed(1)}°)`, `TIPPED OVER (${tiltDeg.toFixed(1)}°)`);
        } else if (useCase === 'ascent' && lastView.t >= tAscentEnd) {
          ascDone = true;
          playing = false;
          q('sh-play').textContent = playLabel(false);
          q('sh-verdict').className = 'badge ok';
          q('sh-verdict').textContent = `MECO (${(alt / 1000).toFixed(1)} km)`;
        }
      } else if (useCase === 'full_return' && fullRes?.fullTrace) {
        const cur = fullRes.fullTrace[Math.min(fullIdx, fullRes.fullTrace.length - 1)]!;
        const inc = cur.phase === 'FLIP' || cur.phase === 'LANDING_BURN' ? Math.max(1, Math.round(speed * 0.4)) : Math.max(1, Math.round(speed));
        if (fullIdx < fullRes.fullTrace.length - 1) {
          fullIdx = Math.min(fullRes.fullTrace.length - 1, fullIdx + inc);
          renderFull(fullIdx);
        } else {
          playing = false;
          q('sh-play').textContent = playLabel(false);
        }
      } else if (useCase === 'hoverslam' && hoverRes?.trace) {
        const inc = Math.max(1, Math.round(speed * 0.5));
        if (hoverIdx < hoverRes.trace.length - 1) {
          hoverIdx = Math.min(hoverRes.trace.length - 1, hoverIdx + inc);
          renderHover(hoverIdx);
        } else {
          playing = false;
          q('sh-play').textContent = playLabel(false);
        }
      }
    }
    if (!playing) {
      // Garde le scintillement GLSL vivant même en pause (sans déplacer les particules)
      combustionFx.update({ ...lastCombustion, dtS: 0.016, animateParticles: false });
    }
    if (lastEarthSample && (viewCtrl.getMode() === 'earth' || viewCtrl.getMode() === 'quad')) {
      earthView.update(lastEarthSample, viewCtrl.getEarthCameraDistance());
    }
    viewCtrl.render(camTarget, camBaseDist, currentAltM);
  };

  refreshActiveFrame = () => {
    if (isKernelUseCase()) renderAscent(lastView);
    else if (useCase === 'full_return') renderFull(fullIdx);
    else if (useCase === 'hoverslam') renderHover(hoverIdx);
  };

  startUseCase(false);
  loop();

  return () => {
    cancelAnimationFrame(rafId);
    window.removeEventListener('resize', onResize);
    combustionFx.dispose();
    ffPanel.dispose();
    viewCtrl.dispose();
    earthView.setMonteCarloTrajectories(null);
    // Libère géométries et matériaux de la scène, puis le contexte WebGL : sans cela, chaque passage
    // 2c → 2d laisse un contexte actif et le navigateur finit par perdre le plus ancien.
    scene.traverse((obj) => {
      const mesh = obj as THREE.Mesh;
      mesh.geometry?.dispose();
      const mat = mesh.material as THREE.Material | THREE.Material[] | undefined;
      if (Array.isArray(mat)) mat.forEach((m) => m.dispose());
      else mat?.dispose();
    });
    renderer.dispose();
    renderer.forceContextLoss();
    renderer.domElement.remove();
  };
}
