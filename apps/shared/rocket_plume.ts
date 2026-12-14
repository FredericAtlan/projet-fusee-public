import * as THREE from 'three';

export type PropellantStyle = 'rp1-lox' | 'methalox';

export interface RocketCombustionOptions {
  readonly style: PropellantStyle;
  /** Échelle géométrique du lanceur (1.0 pour Falcon 9 ~40 m, ~0.48 pour micro-lanceur N2 ~19 m). */
  readonly vehicleScale: number;
  /** Position Y (dans `stack`) de la sortie tuyère / pivot cardan (0 par défaut). */
  readonly nozzleOffsetY?: number;
  /** Position Y (dans `stack`) des buses RCS supérieures. */
  readonly rcsY: number;
  /** Distance radiale (dans `stack`) des buses RCS. */
  readonly rcsRadius: number;
  /** Position Y (dans `stack`) du cône transsonique (haut inter-étage / coiffe). */
  readonly vaporConeY: number;
  /** Rayon du fuselage (m) pour calibrer le cône transsonique et la lueur plasma. */
  readonly bodyRadius: number;
}

export interface CombustionVisualInput {
  /** Pas de temps visuel (s), typiquement ~0.016 s. */
  readonly dtS: number;
  readonly firing: boolean;
  /** Régime moteur normalisé (0..1+). */
  readonly throttle: number;
  /** Nombre de moteurs allumés (1, 3 ou 9). */
  readonly nEngines: number;
  /** Pression atmosphérique réelle US76 [Pa] (pilote Mach diamonds & expansion méduse). */
  readonly pAmbPa: number;
  /** Altitude réelle au-dessus du sol / de la barge [m]. */
  readonly altM: number;
  /** Nombre de Mach réel (pilote le cône de condensation transsonique). */
  readonly mach: number;
  /** Pression dynamique réelle [Pa]. */
  readonly qDynPa: number;
  /** Flux thermique Sutton-Graves [kW/m²] (pilote la lueur plasma de rentrée). */
  readonly heatFluxKWm2: number;
  /** True sur barge d'atterrissage (souffle circulaire), false sur pas de tir (déluge vapeur). */
  readonly isLanding: boolean;
  /** Position X locale (dans le repère du groupe sol) du point d'impact du jet. */
  readonly groundOriginX: number;
  /** Position Z locale (dans le repère du groupe sol) du point d'impact du jet. */
  readonly groundOriginZ: number;
  /** Intensités des 4 grappes RCS N2 (0..1). */
  readonly rcsLeft: number;
  readonly rcsRight: number;
  readonly rcsFront: number;
  readonly rcsBack: number;
  /** Si false (simulation en pause), fige l'advection des particules au sol. */
  readonly animateParticles?: boolean;
}

/** Crée une texture radiale douce procédurale (halo tuyère ou nuage de vapeur). */
function createSoftRadialTexture(innerHex: string, midHex: string, outerRgba: string): THREE.CanvasTexture {
  const size = 128;
  const cv = document.createElement('canvas');
  cv.width = size;
  cv.height = size;
  const ctx = cv.getContext('2d')!;
  const cx = size / 2;
  const g = ctx.createRadialGradient(cx, cx, 0, cx, cx, cx);
  g.addColorStop(0.0, innerHex);
  g.addColorStop(0.32, midHex);
  g.addColorStop(1.0, outerRgba);
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, size, size);
  const tex = new THREE.CanvasTexture(cv);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/** Géométrie normalisée de panache (y = 0 en sortie tuyère -> y = -1 en pointe, 28×36 segments). */
function createNormalizedPlumeGeometry(): THREE.BufferGeometry {
  const geo = new THREE.CylinderGeometry(1.0, 0.35, 1.0, 28, 36, true);
  geo.translate(0, -0.5, 0);
  return geo;
}

const PLUME_VERTEX_SHADER = /* glsl */ `
  uniform float uTime;
  uniform float uVacuum;
  uniform float uThrottle;
  uniform float uLength;
  uniform float uBaseRadius;
  uniform float uOuterLayer;

  varying float vT;
  varying vec2 vUv;
  varying vec3 vNormalView;
  varying vec3 vViewDir;

  void main() {
    vUv = uv;
    // t = 0 à la sortie tuyère, t = 1 à l'extrémité basse du panache
    float t = clamp(-position.y, 0.0, 1.0);
    vT = t;

    // Profil radial aérodynamique :
    // - Sol (uVacuum=0) : jet tendu avec légers renflements périodiques (cellules de choc) puis effilement
    // - Haute altitude (uVacuum->1) : évasement parabolique large type « méduse » (jellyfish plume)
    float angle = atan(position.z, position.x);
    float barrelWave = 1.0 + (1.0 - uVacuum) * 0.09 * sin(t * 26.0 - uTime * 3.0) * (1.0 - t);
    float seaProfile = mix(1.0, 0.14, pow(t, 0.78)) * barrelWave;
    float jellyFlare = 1.0 + uVacuum * mix(3.4, 6.2, uOuterLayer) * pow(t, 0.68);
    float profile = mix(seaProfile, jellyFlare * (1.0 - 0.18 * t * t), uVacuum * 0.88);

    // Légère turbulence radiale animée vers le bas
    float turb = 1.0 + (0.04 + 0.06 * uOuterLayer) * t * sin(angle * 4.0 + t * 18.0 - uTime * 22.0);
    float rScale = uBaseRadius * max(0.06, profile * turb);

    vec3 pos = vec3(
      cos(angle) * rScale,
      -t * uLength,
      sin(angle) * rScale
    );

    // Normale approximée dans le plan cylindrique pour l'adoucissement Fresnel des bords
    vec3 approxN = normalize(vec3(cos(angle), 0.12 * (1.0 - uVacuum), sin(angle)));
    vec4 mvPos = modelViewMatrix * vec4(pos, 1.0);
    vNormalView = normalize(normalMatrix * approxN);
    vViewDir = normalize(-mvPos.xyz);
    gl_Position = projectionMatrix * mvPos;
  }
`;

const PLUME_FRAGMENT_SHADER = /* glsl */ `
  uniform float uTime;
  uniform float uVacuum;
  uniform float uThrottle;
  uniform float uOuterLayer;
  uniform vec3 uCoreColor;
  uniform vec3 uMidColor;
  uniform vec3 uEdgeColor;

  varying float vT;
  varying vec2 vUv;
  varying vec3 vNormalView;
  varying vec3 vViewDir;

  float hash21(vec2 p) {
    p = fract(p * vec2(123.34, 456.21));
    p += dot(p, p + 45.32);
    return fract(p.x * p.y);
  }

  float vnoise(vec2 p) {
    vec2 i = floor(p);
    vec2 f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    float a = hash21(i);
    float b = hash21(i + vec2(1.0, 0.0));
    float c = hash21(i + vec2(0.0, 1.0));
    float d = hash21(i + vec2(1.0, 1.0));
    return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
  }

  void main() {
    // Bruit turbulent advecté rapidement vers le bas
    vec2 flowUv = vec2(vUv.x * 6.0, vT * 9.0 - uTime * 19.0);
    float n1 = vnoise(flowUv);
    float n2 = vnoise(flowUv * 2.3 + vec2(3.1, -uTime * 11.0));
    float turb = 0.65 * n1 + 0.35 * n2;

    // Adoucissement Fresnel sur les bords du cylindre (évite toute arête dure)
    float ndv = abs(dot(normalize(vNormalView), normalize(vViewDir)));
    float softEdge = pow(clamp(ndv, 0.0, 1.0), mix(0.65, 1.35, uOuterLayer));

    // Diamants de choc (Mach diamonds) : nœuds périodiques nets en basse atmosphère
    float diamondWave = max(0.0, cos(vT * 31.4159 - 0.8));
    float machDiamonds = pow(diamondWave, 7.0)
      * (1.0 - uVacuum * 0.92)
      * smoothstep(0.02, 0.1, vT)
      * smoothstep(0.82, 0.18, vT);

    // Enveloppe axiale (entrée douce à la tuyère, extinction progressive en pointe)
    float axialFade = smoothstep(0.0, 0.04, vT) * pow(max(0.0, 1.0 - vT), mix(1.15, 1.75, uOuterLayer));

    // Couleur : cœur blanc incandescent -> milieu ergol -> bord/méduse
    vec3 col = mix(uCoreColor, uMidColor, smoothstep(0.05, 0.52, vT + 0.15 * uOuterLayer));
    col = mix(col, uEdgeColor, smoothstep(0.38, 0.95, vT + 0.25 * uVacuum));
    // Rehausse les Mach diamonds en blanc-chaud / bleu-blanc
    col += uCoreColor * machDiamonds * mix(1.45, 0.45, uOuterLayer);

    // Effet « méduse » en haute altitude : halo externe irisé sur la cloche évasée
    float jellySheen = uVacuum * uOuterLayer * pow(1.0 - ndv, 1.5) * smoothstep(0.05, 0.35, vT) * (1.0 - vT);
    col += mix(uEdgeColor, vec3(0.75, 0.88, 1.0), 0.5) * jellySheen * 0.95;

    float flicker = 0.92 + 0.08 * sin(uTime * 47.0 + vT * 6.0);
    float baseAlpha = axialFade * softEdge * (0.72 + 0.38 * turb) * flicker;
    // En vide, la cloche externe reste bien lisible mais plus éthérée
    float vacAlphaScale = mix(1.0, mix(0.62, 0.48, uOuterLayer), uVacuum);
    float alpha = clamp((baseAlpha + machDiamonds * 0.55) * vacAlphaScale * clamp(uThrottle * 1.15, 0.2, 1.2), 0.0, 0.96);

    if (alpha < 0.01) discard;
    gl_FragColor = vec4(col, alpha);
  }
`;

const RCS_VERTEX_SHADER = /* glsl */ `
  uniform float uVacuum;
  varying float vT;
  varying vec2 vUv;
  varying vec3 vNormalView;
  varying vec3 vViewDir;

  void main() {
    vUv = uv;
    float t = clamp(-position.y, 0.0, 1.0);
    vT = t;
    float angle = atan(position.z, position.x);
    float r = mix(0.18, 1.0 + uVacuum * 1.35, pow(t, 0.72));
    vec3 pos = vec3(cos(angle) * r, -t, sin(angle) * r);
    vec4 mvPos = modelViewMatrix * vec4(pos, 1.0);
    vNormalView = normalize(normalMatrix * normalize(vec3(cos(angle), 0.15, sin(angle))));
    vViewDir = normalize(-mvPos.xyz);
    gl_Position = projectionMatrix * mvPos;
  }
`;

const RCS_FRAGMENT_SHADER = /* glsl */ `
  uniform float uTime;
  uniform float uIntensity;
  varying float vT;
  varying vec2 vUv;
  varying vec3 vNormalView;
  varying vec3 vViewDir;

  void main() {
    float ndv = abs(dot(normalize(vNormalView), normalize(vViewDir)));
    float soft = pow(clamp(ndv, 0.0, 1.0), 1.1);
    float puff = 0.75 + 0.25 * sin(vT * 22.0 - uTime * 36.0 + vUv.x * 12.56);
    float fade = smoothstep(0.0, 0.08, vT) * pow(max(0.0, 1.0 - vT), 1.45);
    float alpha = clamp(fade * soft * puff * uIntensity * 0.72, 0.0, 0.85);
    if (alpha < 0.01) discard;
    vec3 col = mix(vec3(0.95, 0.98, 1.0), vec3(0.68, 0.88, 1.0), vT);
    gl_FragColor = vec4(col, alpha);
  }
`;

const VAPOR_CONE_FRAGMENT_SHADER = /* glsl */ `
  uniform float uTime;
  uniform float uIntensity;
  varying vec2 vUv;
  varying vec3 vNormalView;
  varying vec3 vViewDir;

  void main() {
    float ndv = abs(dot(normalize(vNormalView), normalize(vViewDir)));
    float edge = pow(clamp(ndv, 0.0, 1.0), 0.65);
    float wisp = 0.75 + 0.25 * sin(vUv.x * 25.13 + uTime * 9.0) * cos(vUv.y * 14.0 - uTime * 16.0);
    float axial = smoothstep(0.0, 0.22, vUv.y) * smoothstep(1.0, 0.18, vUv.y);
    float alpha = clamp(axial * edge * wisp * uIntensity * 0.58, 0.0, 0.68);
    if (alpha < 0.01) discard;
    gl_FragColor = vec4(0.92, 0.96, 1.0, alpha);
  }
`;

const PLASMA_FRAGMENT_SHADER = /* glsl */ `
  uniform float uTime;
  uniform float uIntensity;
  varying vec2 vUv;
  varying vec3 vNormalView;
  varying vec3 vViewDir;

  void main() {
    float ndv = abs(dot(normalize(vNormalView), normalize(vViewDir)));
    float rim = pow(clamp(1.0 - ndv * 0.65, 0.0, 1.0), 1.35);
    float flicker = 0.78 + 0.22 * sin(vUv.x * 18.8 + uTime * 28.0) * sin(vUv.y * 12.0 + uTime * 19.0);
    float axial = smoothstep(0.0, 0.2, vUv.y) * smoothstep(1.0, 0.05, vUv.y);
    vec3 col = mix(vec3(1.0, 0.34, 0.08), vec3(1.0, 0.82, 0.45), pow(rim, 1.4));
    col = mix(col, vec3(1.0, 0.22, 0.58), 0.18 * (1.0 - vUv.y));
    float alpha = clamp(axial * rim * flicker * uIntensity * 0.85, 0.0, 0.92);
    if (alpha < 0.01) discard;
    gl_FragColor = vec4(col, alpha);
  }
`;

const SIMPLE_V_SHADER = /* glsl */ `
  varying vec2 vUv;
  varying vec3 vNormalView;
  varying vec3 vViewDir;
  void main() {
    vUv = uv;
    vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
    vNormalView = normalize(normalMatrix * normal);
    vViewDir = normalize(-mvPos.xyz);
    gl_Position = projectionMatrix * mvPos;
  }
`;

interface SteamParticle {
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  age: number;
  life: number;
  warmth: number;
}

/**
 * Ensemble complet des 6 leviers visuels de combustion & aéro-thermique (100 % graphique, zéro physique) :
 * 1. Panache GLSL bi-couche animé + Mach diamonds (signature RP-1/LOX vs Méthane LOX/LCH4, 9×/3×/1×)
 * 2. Expansion du panache pilotée par P_AMB US76 -> effet « méduse » en haute altitude
 * 3. Particules de vapeur pas de tir (déluge) & souffle circulaire sur la barge
 * 4. PointLight dynamique vacillante + halo additif au culot
 * 5. Jets RCS gaz froids N2 en nuages diffus GLSL
 * 6. Cône de condensation transsonique (Mach ~1) + lueur plasma de rentrée (flux Sutton-Graves)
 */
export class RocketCombustionVisuals {
  /** Groupe panache + lumière + halo à accrocher dans `nozzlePivot`. */
  readonly nozzleFxGroup = new THREE.Group();
  /** Groupe RCS diffus + cône transsonique + plasma à accrocher dans `stack`. */
  readonly bodyFxGroup = new THREE.Group();
  /** Nuage de particules sol/barge à accrocher dans `worldGroup` (ou `scene`). */
  readonly groundParticles: THREE.Points;

  private readonly opts: RocketCombustionOptions;
  private readonly coreMat: THREE.ShaderMaterial;
  private readonly outerMat: THREE.ShaderMaterial;
  private readonly coreMesh: THREE.Mesh;
  private readonly outerMesh: THREE.Mesh;
  private readonly glowSprite: THREE.Sprite;
  private readonly engineLight: THREE.PointLight;

  private readonly rcsMeshes: {
    readonly left: { mesh: THREE.Mesh; mat: THREE.ShaderMaterial };
    readonly right: { mesh: THREE.Mesh; mat: THREE.ShaderMaterial };
    readonly front: { mesh: THREE.Mesh; mat: THREE.ShaderMaterial };
    readonly back: { mesh: THREE.Mesh; mat: THREE.ShaderMaterial };
  };

  private readonly vaporCone: THREE.Mesh;
  private readonly vaporMat: THREE.ShaderMaterial;
  private readonly plasmaShield: THREE.Mesh;
  private readonly plasmaMat: THREE.ShaderMaterial;

  private readonly maxParticles = 260;
  private readonly particles: SteamParticle[] = [];
  private readonly pPosArr: Float32Array;
  private readonly pColArr: Float32Array;
  private readonly pPosAttr: THREE.BufferAttribute;
  private readonly pColAttr: THREE.BufferAttribute;
  private readonly pGeo: THREE.BufferGeometry;
  private readonly pMat: THREE.PointsMaterial;
  private spawnCursor = 0;
  private simTime = 0;
  private prng = 424242;

  constructor(opts: RocketCombustionOptions) {
    this.opts = opts;
    const isMeth = opts.style === 'methalox';

    // Palette signature ergol
    const coreColor = isMeth ? new THREE.Color(0xe6f7ff) : new THREE.Color(0xfffbe6);
    const midColor = isMeth ? new THREE.Color(0x4f9cff) : new THREE.Color(0xff9c38);
    const edgeColor = isMeth ? new THREE.Color(0x8b5cf6) : new THREE.Color(0xea580c);

    // --- 1 & 2. Panache GLSL bi-couche + Mach diamonds + Méduse ---
    const plumeGeo = createNormalizedPlumeGeometry();
    const makePlumeMat = (outerLayer: number) =>
      new THREE.ShaderMaterial({
        uniforms: {
          uTime: { value: 0 },
          uVacuum: { value: 0 },
          uThrottle: { value: 1 },
          uLength: { value: 18 * opts.vehicleScale },
          uBaseRadius: { value: (outerLayer > 0.5 ? 1.55 : 0.92) * opts.vehicleScale },
          uOuterLayer: { value: outerLayer },
          uCoreColor: { value: coreColor.clone() },
          uMidColor: { value: midColor.clone() },
          uEdgeColor: { value: edgeColor.clone() },
        },
        vertexShader: PLUME_VERTEX_SHADER,
        fragmentShader: PLUME_FRAGMENT_SHADER,
        transparent: true,
        depthWrite: false,
        side: THREE.DoubleSide,
        blending: THREE.AdditiveBlending,
        fog: false,
      });

    this.coreMat = makePlumeMat(0.0);
    this.outerMat = makePlumeMat(1.0);
    this.coreMesh = new THREE.Mesh(plumeGeo, this.coreMat);
    this.outerMesh = new THREE.Mesh(plumeGeo, this.outerMat);
    this.coreMesh.renderOrder = 4;
    this.outerMesh.renderOrder = 3;
    this.coreMesh.frustumCulled = false;
    this.outerMesh.frustumCulled = false;
    const nozY = opts.nozzleOffsetY ?? -2.0 * opts.vehicleScale;
    this.coreMesh.position.y = nozY;
    this.outerMesh.position.y = nozY;
    this.nozzleFxGroup.add(this.outerMesh);
    this.nozzleFxGroup.add(this.coreMesh);

    // --- 4. Halo additif tuyère + PointLight dynamique ---
    const glowTex = isMeth
      ? createSoftRadialTexture('rgba(235,248,255,0.98)', 'rgba(96,165,250,0.45)', 'rgba(99,102,241,0)')
      : createSoftRadialTexture('rgba(255,252,235,0.98)', 'rgba(251,146,60,0.52)', 'rgba(234,88,12,0)');
    this.glowSprite = new THREE.Sprite(
      new THREE.SpriteMaterial({
        map: glowTex,
        transparent: true,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
        fog: false,
      }),
    );
    this.glowSprite.position.y = nozY - 1.2 * opts.vehicleScale;
    this.glowSprite.renderOrder = 5;
    this.nozzleFxGroup.add(this.glowSprite);

    this.engineLight = new THREE.PointLight(
      isMeth ? 0x7dd3fc : 0xffa040,
      0,
      Math.max(95, 165 * opts.vehicleScale),
      1.55,
    );
    this.engineLight.position.set(0, nozY - 3.5 * opts.vehicleScale, 0);
    this.nozzleFxGroup.add(this.engineLight);
    this.nozzleFxGroup.visible = false;

    // --- 5. Jets RCS gaz froids N2 diffus ---
    const rcsGeo = createNormalizedPlumeGeometry();
    const makeRcsJet = (px: number, pz: number, rx: number, rz: number) => {
      const mat = new THREE.ShaderMaterial({
        uniforms: {
          uTime: { value: 0 },
          uVacuum: { value: 0 },
          uIntensity: { value: 0 },
        },
        vertexShader: RCS_VERTEX_SHADER,
        fragmentShader: RCS_FRAGMENT_SHADER,
        transparent: true,
        depthWrite: false,
        side: THREE.DoubleSide,
        blending: THREE.AdditiveBlending,
        fog: false,
      });
      const mesh = new THREE.Mesh(rcsGeo, mat);
      const s = Math.max(0.5, opts.vehicleScale);
      mesh.scale.set(0.95 * s, 6.2 * s, 0.95 * s);
      mesh.position.set(px, opts.rcsY, pz);
      mesh.rotation.set(rx, 0, rz);
      mesh.visible = false;
      mesh.renderOrder = 4;
      this.bodyFxGroup.add(mesh);
      return { mesh, mat };
    };
    this.rcsMeshes = {
      left: makeRcsJet(-opts.rcsRadius, 0, 0, -Math.PI / 2),
      right: makeRcsJet(opts.rcsRadius, 0, 0, Math.PI / 2),
      front: makeRcsJet(0, opts.rcsRadius, -Math.PI / 2, 0),
      back: makeRcsJet(0, -opts.rcsRadius, Math.PI / 2, 0),
    };

    // --- 6a. Cône de condensation transsonique (Prandtl-Glauert) ---
    const vcGeo = new THREE.CylinderGeometry(
      opts.bodyRadius * 1.15,
      opts.bodyRadius * 4.8,
      opts.bodyRadius * 4.2,
      28,
      1,
      true,
    );
    this.vaporMat = new THREE.ShaderMaterial({
      uniforms: { uTime: { value: 0 }, uIntensity: { value: 0 } },
      vertexShader: SIMPLE_V_SHADER,
      fragmentShader: VAPOR_CONE_FRAGMENT_SHADER,
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      fog: false,
    });
    this.vaporCone = new THREE.Mesh(vcGeo, this.vaporMat);
    this.vaporCone.position.y = opts.vaporConeY;
    this.vaporCone.visible = false;
    this.vaporCone.renderOrder = 3;
    this.bodyFxGroup.add(this.vaporCone);

    // --- 6b. Lueur plasma de rentrée (bouclier culot + jupe moteur) ---
    const plGeo = new THREE.SphereGeometry(opts.bodyRadius * 1.95, 24, 16, 0, Math.PI * 2, Math.PI * 0.42, Math.PI * 0.58);
    this.plasmaMat = new THREE.ShaderMaterial({
      uniforms: { uTime: { value: 0 }, uIntensity: { value: 0 } },
      vertexShader: SIMPLE_V_SHADER,
      fragmentShader: PLASMA_FRAGMENT_SHADER,
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending,
      fog: false,
    });
    this.plasmaShield = new THREE.Mesh(plGeo, this.plasmaMat);
    this.plasmaShield.scale.set(1.25, 2.2, 1.25);
    this.plasmaShield.position.y = 3.2 * opts.vehicleScale;
    this.plasmaShield.visible = false;
    this.plasmaShield.renderOrder = 4;
    this.bodyFxGroup.add(this.plasmaShield);

    // --- 3. Particules vapeur pas de tir / souffle barge (zéro GC) ---
    this.pPosArr = new Float32Array(this.maxParticles * 3);
    this.pColArr = new Float32Array(this.maxParticles * 3);
    for (let i = 0; i < this.maxParticles; i += 1) {
      this.particles.push({ x: 0, y: -9999, z: 0, vx: 0, vy: 0, vz: 0, age: 99, life: 1, warmth: 0 });
      this.pPosArr[i * 3 + 1] = -9999;
    }
    this.pPosAttr = new THREE.BufferAttribute(this.pPosArr, 3);
    this.pColAttr = new THREE.BufferAttribute(this.pColArr, 3);
    this.pGeo = new THREE.BufferGeometry();
    this.pGeo.setAttribute('position', this.pPosAttr);
    this.pGeo.setAttribute('color', this.pColAttr);

    const smokeTex = createSoftRadialTexture('rgba(255,255,255,0.92)', 'rgba(226,238,250,0.48)', 'rgba(200,220,240,0)');
    this.pMat = new THREE.PointsMaterial({
      map: smokeTex,
      size: 16 * Math.max(0.65, opts.vehicleScale),
      sizeAttenuation: true,
      vertexColors: true,
      transparent: true,
      opacity: 0.62,
      depthWrite: false,
      fog: false,
    });
    this.groundParticles = new THREE.Points(this.pGeo, this.pMat);
    this.groundParticles.frustumCulled = false;
    this.groundParticles.renderOrder = 2;
  }

  private rand(): number {
    this.prng = (this.prng * 1664525 + 1013904223) >>> 0;
    return this.prng / 4294967296;
  }

  resetParticles(): void {
    for (let i = 0; i < this.maxParticles; i += 1) {
      const p = this.particles[i]!;
      p.age = 99;
      p.y = -9999;
      this.pPosArr[i * 3] = 0;
      this.pPosArr[i * 3 + 1] = -9999;
      this.pPosArr[i * 3 + 2] = 0;
    }
    this.pPosAttr.needsUpdate = true;
  }

  update(inp: CombustionVisualInput): void {
    const dt = Math.min(Math.max(inp.dtS, 0.001), 0.05);
    this.simTime += dt;

    // Facteur vide continu [0 = niveau mer 101 kPa, 1 = vide spatial > 60 km]
    const pFrac = Math.max(0, Math.min(1, inp.pAmbPa / 101_325.0));
    const vac = Math.pow(1.0 - pFrac, 1.35);

    // --- 1, 2 & 4. Panache GLSL + Méduse + Halo + PointLight ---
    const active = inp.firing && inp.throttle > 0.015;
    this.nozzleFxGroup.visible = active;
    if (active) {
      const engFactor = inp.nEngines >= 9 ? 1.55 : inp.nEngines >= 3 ? 1.18 : 0.85;
      const sc = this.opts.vehicleScale;
      const thr = Math.max(0.2, Math.min(1.4, inp.throttle));
      const baseLen = (16 + 18 * thr + 26 * vac) * sc * (0.72 + 0.28 * engFactor);
      const baseRad = 1.25 * sc * engFactor * (0.78 + 0.25 * thr);

      this.coreMat.uniforms.uTime!.value = this.simTime;
      this.coreMat.uniforms.uVacuum!.value = vac;
      this.coreMat.uniforms.uThrottle!.value = thr;
      this.coreMat.uniforms.uLength!.value = baseLen * 0.78;
      this.coreMat.uniforms.uBaseRadius!.value = baseRad * 0.66;

      this.outerMat.uniforms.uTime!.value = this.simTime;
      this.outerMat.uniforms.uVacuum!.value = vac;
      this.outerMat.uniforms.uThrottle!.value = thr;
      this.outerMat.uniforms.uLength!.value = baseLen;
      this.outerMat.uniforms.uBaseRadius!.value = baseRad;

      const flicker = 0.88 + 0.12 * Math.sin(this.simTime * 53.0) * Math.cos(this.simTime * 31.0);
      const glowScale = (7.5 + 8.5 * thr + 10.0 * vac) * sc * engFactor * flicker;
      this.glowSprite.scale.set(glowScale, glowScale * 0.85, 1);

      this.engineLight.intensity = (2.8 + 4.8 * thr) * engFactor * flicker;
    } else {
      this.engineLight.intensity = 0;
    }

    // --- 5. Jets RCS gaz froids N2 diffus ---
    const updateRcs = (slot: { mesh: THREE.Mesh; mat: THREE.ShaderMaterial }, val: number) => {
      const on = val > 0.03;
      slot.mesh.visible = on;
      if (on) {
        slot.mat.uniforms.uTime!.value = this.simTime;
        slot.mat.uniforms.uVacuum!.value = vac;
        slot.mat.uniforms.uIntensity!.value = Math.min(1, val);
      }
    };
    updateRcs(this.rcsMeshes.left, inp.rcsLeft);
    updateRcs(this.rcsMeshes.right, inp.rcsRight);
    updateRcs(this.rcsMeshes.front, inp.rcsFront);
    updateRcs(this.rcsMeshes.back, inp.rcsBack);

    // --- 6a. Cône de condensation transsonique (Mach 0.93 – 1.09, air humide < 18 km) ---
    const machDelta = (inp.mach - 1.01) / 0.062;
    const airHum = Math.max(0, 1 - inp.altM / 18_000);
    const vaporInt = Math.exp(-machDelta * machDelta) * airHum * Math.min(1, inp.qDynPa / 8_000);
    this.vaporCone.visible = vaporInt > 0.04;
    if (this.vaporCone.visible) {
      this.vaporMat.uniforms.uTime!.value = this.simTime;
      this.vaporMat.uniforms.uIntensity!.value = vaporInt;
    }

    // --- 6b. Lueur plasma de rentrée (flux thermique Sutton-Graves > 22 kW/m²) ---
    const plasmaInt = Math.max(0, Math.min(1, (inp.heatFluxKWm2 - 22.0) / 145.0));
    this.plasmaShield.visible = plasmaInt > 0.03;
    if (this.plasmaShield.visible) {
      this.plasmaMat.uniforms.uTime!.value = this.simTime;
      this.plasmaMat.uniforms.uIntensity!.value = plasmaInt;
    }

    // --- 3. Particules de vapeur au pas de tir / souffle sur la barge ---
    if (inp.animateParticles === false) return;
    const maxGroundAlt = inp.isLanding ? 55.0 : 95.0;
    const groundProximity = active && inp.altM < maxGroundAlt ? 1.0 - inp.altM / maxGroundAlt : 0.0;
    const spawnCount = groundProximity > 0.02 ? Math.max(2, Math.round(groundProximity * 10)) : 0;
    const sc = Math.max(0.55, this.opts.vehicleScale);

    for (let s = 0; s < spawnCount; s += 1) {
      const p = this.particles[this.spawnCursor]!;
      this.spawnCursor = (this.spawnCursor + 1) % this.maxParticles;
      const ang = this.rand() * Math.PI * 2;
      const radialSpeed = (inp.isLanding ? 22 : 34) * sc * (0.45 + 0.85 * this.rand()) * (0.4 + 0.6 * groundProximity);
      const r0 = (1.5 + 3.5 * this.rand()) * sc;
      p.x = inp.groundOriginX + Math.cos(ang) * r0;
      p.y = (inp.isLanding ? 2.6 : 1.6) + this.rand() * 2.2;
      p.z = inp.groundOriginZ + Math.sin(ang) * r0;
      p.vx = Math.cos(ang) * radialSpeed;
      p.vy = (2.5 + 8.5 * this.rand()) * sc;
      p.vz = Math.sin(ang) * radialSpeed;
      p.age = 0;
      p.life = (inp.isLanding ? 0.9 : 1.8) + this.rand() * 1.1;
      p.warmth = groundProximity * (this.opts.style === 'methalox' ? 0.35 : 0.78);
    }

    let anyAlive = false;
    for (let i = 0; i < this.maxParticles; i += 1) {
      const p = this.particles[i]!;
      if (p.age < p.life) {
        anyAlive = true;
        p.age += dt;
        const lifeFrac = Math.min(1, p.age / p.life);
        // Freinage aérodynamique horizontal + léger panache ascendant en fin de vie
        const drag = Math.exp(-1.45 * dt);
        p.vx *= drag;
        p.vz *= drag;
        p.vy = p.vy * Math.exp(-0.6 * dt) + 2.2 * dt;
        p.x += p.vx * dt;
        p.y = Math.max(1.2, p.y + p.vy * dt);
        p.z += p.vz * dt;

        this.pPosArr[i * 3] = p.x;
        this.pPosArr[i * 3 + 1] = p.y;
        this.pPosArr[i * 3 + 2] = p.z;

        // Transition couleur : reflet flamme près de la tuyère -> vapeur blanche -> dissipation sombre
        const fade = Math.sin(Math.min(1, lifeFrac) * Math.PI);
        const warm = p.warmth * Math.max(0, 1 - lifeFrac * 2.4);
        const rC = (0.86 + 0.14 * warm) * fade;
        const gC = (0.91 - 0.12 * warm) * fade;
        const bC = (0.96 - 0.42 * warm) * fade;
        this.pColArr[i * 3] = rC;
        this.pColArr[i * 3 + 1] = gC;
        this.pColArr[i * 3 + 2] = bC;
      } else if (this.pPosArr[i * 3 + 1] !== -9999) {
        this.pPosArr[i * 3 + 1] = -9999;
      }
    }
    this.groundParticles.visible = anyAlive;
    if (anyAlive || spawnCount > 0) {
      this.pPosAttr.needsUpdate = true;
      this.pColAttr.needsUpdate = true;
    }
  }

  dispose(): void {
    this.coreMat.dispose();
    this.outerMat.dispose();
    this.coreMesh.geometry.dispose();
    this.glowSprite.material.map?.dispose();
    this.glowSprite.material.dispose();
    this.rcsMeshes.left.mat.dispose();
    this.rcsMeshes.right.mat.dispose();
    this.rcsMeshes.front.mat.dispose();
    this.rcsMeshes.back.mat.dispose();
    this.rcsMeshes.left.mesh.geometry.dispose();
    this.vaporMat.dispose();
    this.vaporCone.geometry.dispose();
    this.plasmaMat.dispose();
    this.plasmaShield.geometry.dispose();
    this.pGeo.dispose();
    this.pMat.map?.dispose();
    this.pMat.dispose();
  }
}
