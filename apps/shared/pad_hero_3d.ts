import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';

export type PadHeroVehicleId = 'veh-falcon9-b5' | 'veh-generique-n2';

export interface PadHeroController {
  setVehicle: (vehicleId: PadHeroVehicleId) => void;
  resetCamera: () => void;
  setAutoRotate: (enabled: boolean) => void;
  isAutoRotate: () => boolean;
  setLeftOverlayWidthPx: (px: number) => void;
  setTimeOfDay: (hours: number) => void;
  getTimeOfDay: () => number;
  setDayCycleAuto: (enabled: boolean) => void;
  isDayCycleAuto: () => boolean;
  dispose: () => void;
}

export interface PadHeroOptions {
  readonly initialTimeHours?: number;
  readonly initialAutoCycle?: boolean;
  readonly onTimeChange?: (hours: number) => void;
}

interface CameraPreset {
  pos: THREE.Vector3;
  target: THREE.Vector3;
  minDist: number;
  maxDist: number;
}

const CAMERA_PRESETS: Record<PadHeroVehicleId, CameraPreset> = {
  'veh-falcon9-b5': {
    // Très gros plan héroïque cadrant la Falcon 9 complète (du socle + pinces jusqu'à la pointe de la coiffe à 76 m avec marge sous le header)
    pos: new THREE.Vector3(80, 46, 102),
    target: new THREE.Vector3(-1.5, 40, 0),
    minDist: 16,
    maxDist: 280,
  },
  'veh-generique-n2': {
    // Très gros plan héroïque sur le Micro-lanceur N2 complet (19 m) + sa tour ombilicale (22 m)
    pos: new THREE.Vector3(24, 14.5, 29),
    target: new THREE.Vector3(-1.2, 11.5, 0),
    minDist: 6,
    maxDist: 130,
  },
};

interface DynamicSkyHandle {
  mesh: THREE.Mesh;
  uniforms: {
    uSunDir: { value: THREE.Vector3 };
    uDay: { value: number };
    uTwilight: { value: number };
    uNight: { value: number };
    uTime: { value: number };
  };
}

function createCoastalSkyDome(): DynamicSkyHandle {
  const skyGeo = new THREE.SphereGeometry(1800, 48, 32);
  const uniforms = {
    uSunDir: { value: new THREE.Vector3(0.55, 0.32, -0.77).normalize() },
    uDay: { value: 1.0 },
    uTwilight: { value: 0.0 },
    uNight: { value: 0.0 },
    uTime: { value: 0.0 },
  };
  const skyMat = new THREE.ShaderMaterial({
    side: THREE.BackSide,
    depthWrite: false,
    uniforms,
    vertexShader: /* glsl */ `
      varying vec3 vWorldDir;
      void main() {
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vWorldDir = normalize(position);
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform vec3 uSunDir;
      uniform float uDay;
      uniform float uTwilight;
      uniform float uNight;
      uniform float uTime;
      varying vec3 vWorldDir;

      float hash(vec2 p) {
        return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453123);
      }
      float noise(vec2 p) {
        vec2 i = floor(p);
        vec2 f = fract(p);
        f = f * f * (3.0 - 2.0 * f);
        return mix(
          mix(hash(i), hash(i + vec2(1.0, 0.0)), f.x),
          mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), f.x),
          f.y
        );
      }
      float fbm(vec2 p) {
        float v = 0.0;
        float a = 0.5;
        for (int i = 0; i < 4; i++) {
          v += a * noise(p);
          p *= 2.04;
          a *= 0.5;
        }
        return v;
      }

      void main() {
        vec3 d = normalize(vWorldDir);
        float h = clamp(d.y, -0.2, 1.0);
        float hp = max(h, 0.0);

        // Palette Jour
        vec3 dayZenith = vec3(0.06, 0.17, 0.39);
        vec3 dayMid    = vec3(0.18, 0.44, 0.74);
        vec3 dayHoriz  = vec3(0.68, 0.81, 0.92);

        // Palette Crépuscule / Coucher de soleil
        vec3 twiZenith = vec3(0.06, 0.08, 0.24);
        vec3 twiMid    = vec3(0.38, 0.22, 0.36);
        vec3 twiHoriz  = vec3(0.98, 0.46, 0.20);

        // Palette Nuit étoilée
        vec3 nitZenith = vec3(0.008, 0.014, 0.042);
        vec3 nitMid    = vec3(0.018, 0.036, 0.085);
        vec3 nitHoriz  = vec3(0.055, 0.095, 0.175);

        vec3 zenith = mix(nitZenith, dayZenith, uDay);
        zenith = mix(zenith, twiZenith, uTwilight * 0.75);
        vec3 midSky = mix(nitMid, dayMid, uDay);
        midSky = mix(midSky, twiMid, uTwilight * 0.85);
        vec3 horizon = mix(nitHoriz, dayHoriz, uDay);
        horizon = mix(horizon, twiHoriz, uTwilight * 0.92);

        vec3 col = mix(horizon, midSky, smoothstep(0.0, 0.26, hp));
        col = mix(col, zenith, smoothstep(0.20, 0.82, hp));
        if (h < 0.0) {
          col = mix(horizon * 0.65, vec3(0.02, 0.04, 0.08), smoothstep(0.0, -0.15, h));
        }

        // Disque solaire + halo embrasé au coucher/lever
        float sunAmt = max(dot(d, normalize(uSunDir)), 0.0);
        float sunAbove = smoothstep(-0.10, 0.06, uSunDir.y);
        vec3 haloCol = mix(vec3(1.0, 0.42, 0.14), vec3(1.0, 0.86, 0.60), uDay);
        vec3 discCol = mix(vec3(1.0, 0.68, 0.32), vec3(1.0, 0.97, 0.88), uDay);
        col += haloCol * pow(sunAmt, 7.0) * (0.32 + 0.68 * uTwilight) * sunAbove;
        col += discCol * pow(sunAmt, 380.0) * 1.45 * smoothstep(-0.04, 0.02, uSunDir.y);

        // Voiles de cirrus éclairés selon l'heure
        if (h > 0.025) {
          vec2 uv = d.xz / (h + 0.18) * 1.15 + vec2(uTime * 0.0025, 0.0);
          float c = fbm(uv);
          float cloudMask = smoothstep(0.52, 0.80, c) * smoothstep(0.025, 0.20, h) * smoothstep(0.95, 0.30, h);
          vec3 cloudDay = mix(vec3(0.86, 0.91, 0.96), vec3(1.0, 0.92, 0.82), pow(sunAmt, 3.0));
          vec3 cloudTwi = mix(vec3(0.32, 0.20, 0.34), vec3(1.0, 0.56, 0.28), pow(sunAmt, 2.0));
          vec3 cloudNit = vec3(0.05, 0.08, 0.14);
          vec3 cloudCol = mix(cloudNit, cloudDay, uDay);
          cloudCol = mix(cloudCol, cloudTwi, uTwilight * 0.9);
          col = mix(col, cloudCol, cloudMask * (0.28 + 0.32 * uDay + 0.30 * uTwilight));
        }

        // Voie lactée subtile la nuit
        if (uNight > 0.02 && h > 0.04) {
          float band = exp(-pow((d.x * 0.65 + d.y * 0.55 - d.z * 0.35), 2.0) * 18.0);
          float mw = fbm(d.xz / (h + 0.35) * 3.2) * band;
          col += vec3(0.20, 0.28, 0.48) * mw * uNight * 0.32 * smoothstep(0.04, 0.28, h);
        }

        gl_FragColor = vec4(col, 1.0);
      }
    `,
  });
  return { mesh: new THREE.Mesh(skyGeo, skyMat), uniforms };
}

/** Voûte étoilée nocturne fixe (900 étoiles de teintes variées). */
function createNightStarfield(): { points: THREE.Points; material: THREE.PointsMaterial } {
  const count = 900;
  const positions = new Float32Array(count * 3);
  const colors = new Float32Array(count * 3);
  let seed = 4219;
  const rand = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  for (let i = 0; i < count; i++) {
    const theta = rand() * Math.PI * 2;
    const u = 0.06 + rand() * 0.94; // au-dessus de l'horizon
    const r = 1520;
    const sinPhi = Math.sqrt(Math.max(0, 1 - u * u));
    positions[i * 3] = r * sinPhi * Math.cos(theta);
    positions[i * 3 + 1] = r * u;
    positions[i * 3 + 2] = r * sinPhi * Math.sin(theta);

    const tint = rand();
    const bright = 0.55 + rand() * 0.45;
    colors[i * 3] = (tint > 0.8 ? 1.0 : tint < 0.25 ? 0.72 : 0.94) * bright;
    colors[i * 3 + 1] = (tint > 0.8 ? 0.88 : 0.94) * bright;
    colors[i * 3 + 2] = (tint > 0.8 ? 0.68 : 1.0) * bright;
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  const material = new THREE.PointsMaterial({
    size: 3.6,
    vertexColors: true,
    transparent: true,
    opacity: 0,
    depthWrite: false,
    sizeAttenuation: true,
  });
  return { points: new THREE.Points(geo, material), material };
}

interface MeteorItem {
  mesh: THREE.Mesh;
  mat: THREE.MeshBasicMaterial;
  start: THREE.Vector3;
  dir: THREE.Vector3;
  speed: number;
  maxDist: number;
  age: number;
  life: number;
  delay: number;
}

/** Pluie d'étoiles filantes 3D visible la nuit à travers la voûte céleste. */
function createMeteorShower(): {
  group: THREE.Group;
  update: (dt: number, nightFactor: number) => void;
} {
  const group = new THREE.Group();
  const meteors: MeteorItem[] = [];

  // Cône très fin simulant une tête lumineuse + longue traînée d'étoile filante
  const meteorGeo = new THREE.ConeGeometry(0.95, 42, 6, 1, true);
  meteorGeo.translate(0, -21, 0);
  meteorGeo.rotateX(Math.PI / 2);

  let seed = 9001;
  const rand = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 4294967296;
  };

  function resetMeteor(m: MeteorItem, initialStagger = false): void {
    // Radiant haut dans le ciel nocturne face à la caméra (-z / ±x) pour qu'elles traversent le champ
    const az = -Math.PI * 0.55 + (rand() - 0.5) * Math.PI * 1.45;
    const elev = 0.28 + rand() * 0.52;
    const r = 720 + rand() * 340;
    m.start.set(
      Math.cos(az) * Math.cos(elev) * r,
      Math.sin(elev) * r + 80,
      Math.sin(az) * Math.cos(elev) * r,
    );

    // Direction diagonale plongeante vers l'horizon (pluie d'étoiles cohérente)
    m.dir
      .set(0.55 + (rand() - 0.5) * 0.35, -0.58 - rand() * 0.32, 0.22 + (rand() - 0.5) * 0.45)
      .normalize();

    m.speed = 340 + rand() * 260;
    m.life = 0.65 + rand() * 0.85;
    m.maxDist = m.speed * m.life;
    m.delay = initialStagger ? rand() * 2.4 : 0.15 + rand() * 1.9;
    m.age = -m.delay;

    const sc = 0.75 + rand() * 1.05;
    m.mesh.scale.set(sc * 0.85, sc * 0.85, sc * (0.9 + rand() * 0.8));
    m.mesh.position.copy(m.start);
    const lookTarget = m.start.clone().add(m.dir);
    m.mesh.lookAt(lookTarget);
    m.mat.opacity = 0;
  }

  for (let i = 0; i < 16; i++) {
    const color = i % 4 === 0 ? 0xfde68a : i % 3 === 0 ? 0xbae6fd : 0xffffff;
    const mat = new THREE.MeshBasicMaterial({
      color,
      transparent: true,
      opacity: 0,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    const mesh = new THREE.Mesh(meteorGeo, mat);
    group.add(mesh);
    const item: MeteorItem = {
      mesh,
      mat,
      start: new THREE.Vector3(),
      dir: new THREE.Vector3(),
      speed: 400,
      maxDist: 300,
      age: 0,
      life: 1,
      delay: 0,
    };
    resetMeteor(item, true);
    meteors.push(item);
  }

  return {
    group,
    update: (dt: number, nightFactor: number) => {
      group.visible = nightFactor > 0.08;
      if (!group.visible) return;
      for (const m of meteors) {
        m.age += dt;
        if (m.age < 0) {
          m.mat.opacity = 0;
          continue;
        }
        if (m.age >= m.life) {
          resetMeteor(m, false);
          continue;
        }
        const frac = m.age / m.life;
        m.mesh.position.copy(m.start).addScaledVector(m.dir, frac * m.maxDist);
        // Flash rapide puis longue extinction douce
        const envelope = Math.sin(Math.pow(frac, 0.65) * Math.PI);
        m.mat.opacity = envelope * nightFactor * 0.95;
      }
    },
  };
}

function buildLatticeTower(
  height: number,
  width: number,
  colorHex: number,
  accentHex: number,
  segments: number,
): THREE.Group {
  const g = new THREE.Group();
  const matSteel = new THREE.MeshStandardMaterial({ color: colorHex, roughness: 0.52, metalness: 0.45 });
  const matAccent = new THREE.MeshStandardMaterial({ color: accentHex, roughness: 0.55, metalness: 0.35 });
  const half = width * 0.5;
  const colR = Math.max(0.11, width * 0.055);

  // 4 colonnes verticales
  for (const sx of [-half, half]) {
    for (const sz of [-half, half]) {
      const col = new THREE.Mesh(new THREE.CylinderGeometry(colR, colR, height, 8), matSteel);
      col.position.set(sx, height * 0.5, sz);
      col.castShadow = true;
      col.receiveShadow = true;
      g.add(col);
    }
  }

  // Niveaux horizontaux + croisillons
  const segH = height / segments;
  const diagLen = Math.hypot(width, segH);
  const diagAngle = Math.atan2(width, segH);
  const braceR = colR * 0.55;

  for (let i = 0; i <= segments; i++) {
    const y = i * segH;
    const mat = i % 2 === 0 ? matSteel : matAccent;
    // 4 traverses horizontales
    const barX1 = new THREE.Mesh(new THREE.BoxGeometry(width, braceR * 2, braceR * 2), mat);
    barX1.position.set(0, y, half);
    const barX2 = barX1.clone();
    barX2.position.set(0, y, -half);
    const barZ1 = new THREE.Mesh(new THREE.BoxGeometry(braceR * 2, braceR * 2, width), mat);
    barZ1.position.set(half, y, 0);
    const barZ2 = barZ1.clone();
    barZ2.position.set(-half, y, 0);
    g.add(barX1, barX2, barZ1, barZ2);

    if (i < segments) {
      const yc = y + segH * 0.5;
      const sign = i % 2 === 0 ? 1 : -1;
      // Croisillons sur les 4 faces
      for (const sz of [-half, half]) {
        const d = new THREE.Mesh(new THREE.CylinderGeometry(braceR * 0.7, braceR * 0.7, diagLen, 6), mat);
        d.position.set(0, yc, sz);
        d.rotation.z = sign * diagAngle;
        g.add(d);
      }
      for (const sx of [-half, half]) {
        const d = new THREE.Mesh(new THREE.CylinderGeometry(braceR * 0.7, braceR * 0.7, diagLen, 6), mat);
        d.position.set(sx, yc, 0);
        d.rotation.x = -sign * diagAngle;
        g.add(d);
      }
    }
  }
  return g;
}

function buildPadComplex(padRadius: number, pedestalHeight: number): THREE.Group {
  const g = new THREE.Group();

  // Sol côtier sablonneux / végétation sombre au loin
  const landMat = new THREE.MeshStandardMaterial({ color: 0x1e2c26, roughness: 0.95, metalness: 0.02 });
  const land = new THREE.Mesh(new THREE.CircleGeometry(420, 48), landMat);
  land.rotation.x = -Math.PI * 0.5;
  land.position.y = -0.12;
  land.receiveShadow = true;
  g.add(land);

  // Océan Atlantique jusqu'à l'horizon
  const seaMat = new THREE.MeshStandardMaterial({ color: 0x0d2847, roughness: 0.28, metalness: 0.35 });
  const sea = new THREE.Mesh(new THREE.RingGeometry(360, 1750, 64), seaMat);
  sea.rotation.x = -Math.PI * 0.5;
  sea.position.y = -0.18;
  g.add(sea);

  // Dalle béton octogonale du pas de tir
  const concreteMat = new THREE.MeshStandardMaterial({ color: 0x5c6674, roughness: 0.88, metalness: 0.06 });
  const darkConcreteMat = new THREE.MeshStandardMaterial({ color: 0x3b434f, roughness: 0.9, metalness: 0.08 });
  const apron = new THREE.Mesh(new THREE.CylinderGeometry(padRadius, padRadius * 1.15, 0.7, 8), concreteMat);
  apron.position.y = 0.35;
  apron.receiveShadow = true;
  g.add(apron);

  // Socle surélevé + carneau de flammes
  const pedW = padRadius * 0.52;
  const pedestal = new THREE.Mesh(new THREE.BoxGeometry(pedW, pedestalHeight, pedW), darkConcreteMat);
  pedestal.position.y = pedestalHeight * 0.5;
  pedestal.castShadow = true;
  pedestal.receiveShadow = true;
  g.add(pedestal);

  // Tunnel carneau noir au centre
  const trench = new THREE.Mesh(
    new THREE.BoxGeometry(pedW * 0.55, pedestalHeight * 0.65, pedW * 1.04),
    new THREE.MeshStandardMaterial({ color: 0x0b0f17, roughness: 0.95 }),
  );
  trench.position.y = pedestalHeight * 0.34;
  g.add(trench);

  // Table de lancement acier + 4 mâchoires / pinces
  const steelMat = new THREE.MeshStandardMaterial({ color: 0x263244, roughness: 0.45, metalness: 0.65 });
  const tableRing = new THREE.Mesh(new THREE.CylinderGeometry(pedW * 0.34, pedW * 0.38, 0.65, 24), steelMat);
  tableRing.position.y = pedestalHeight + 0.32;
  tableRing.castShadow = true;
  g.add(tableRing);

  const clampMat = new THREE.MeshStandardMaterial({ color: 0xf59e0b, roughness: 0.45, metalness: 0.4 });
  for (let i = 0; i < 4; i++) {
    const a = (i * Math.PI) / 2 + Math.PI / 4;
    const r = pedW * 0.24;
    const clamp = new THREE.Mesh(new THREE.BoxGeometry(pedW * 0.08, 1.35, pedW * 0.14), clampMat);
    clamp.position.set(Math.cos(a) * r, pedestalHeight + 1.05, Math.sin(a) * r);
    clamp.rotation.y = -a;
    clamp.castShadow = true;
    g.add(clamp);
  }

  // 4 mâts paratonnerre autour du pas de tir
  const mastDist = padRadius * 0.92;
  const mastH = pedestalHeight * 14.5;
  const mastMat = new THREE.MeshStandardMaterial({ color: 0x7c8a9e, roughness: 0.6, metalness: 0.4 });
  const beaconMat = new THREE.MeshBasicMaterial({ color: 0xf87171 });
  for (let i = 0; i < 4; i++) {
    const a = (i * Math.PI) / 2 + 0.35;
    const mast = new THREE.Mesh(new THREE.CylinderGeometry(0.14, 0.36, mastH, 8), mastMat);
    mast.position.set(Math.cos(a) * mastDist, mastH * 0.5, Math.sin(a) * mastDist);
    g.add(mast);
    const beacon = new THREE.Mesh(new THREE.SphereGeometry(0.45, 8, 8), beaconMat);
    beacon.position.set(Math.cos(a) * mastDist, mastH + 0.4, Math.sin(a) * mastDist);
    g.add(beacon);
  }

  return g;
}

/** Construit la Falcon 9 Block 5 (70 m × 3,7 m) sur pas de tir LC-39A + Strongback. */
function buildFalcon9PadAssembly(): { group: THREE.Group; ventOrigin: THREE.Vector3 } {
  const root = new THREE.Group();
  const baseY = 5.4;
  root.add(buildPadComplex(44, baseY));

  const whiteMat = new THREE.MeshStandardMaterial({ color: 0xf1f5f9, roughness: 0.38, metalness: 0.08 });
  const sootWhiteMat = new THREE.MeshStandardMaterial({ color: 0xd5dce6, roughness: 0.58, metalness: 0.1 });
  const carbonMat = new THREE.MeshStandardMaterial({ color: 0x161b24, roughness: 0.48, metalness: 0.35 });
  const titaniumMat = new THREE.MeshStandardMaterial({ color: 0x475569, roughness: 0.38, metalness: 0.72 });
  const nozzleMat = new THREE.MeshStandardMaterial({ color: 0x262f3d, roughness: 0.32, metalness: 0.8 });

  const rocket = new THREE.Group();
  rocket.position.y = baseY + 0.65;

  // Octaweb + 9 moteurs Merlin 1D (0 -> 2.4 m)
  const octaweb = new THREE.Mesh(new THREE.CylinderGeometry(1.9, 1.98, 2.0, 24), carbonMat);
  octaweb.position.y = 2.0;
  octaweb.castShadow = true;
  rocket.add(octaweb);

  const nozzleGeo = new THREE.CylinderGeometry(0.24, 0.45, 1.35, 14);
  const centerNoz = new THREE.Mesh(nozzleGeo, nozzleMat);
  centerNoz.position.y = 0.65;
  rocket.add(centerNoz);
  for (let i = 0; i < 8; i++) {
    const a = (i * Math.PI) / 4;
    const noz = new THREE.Mesh(nozzleGeo, nozzleMat);
    noz.position.set(Math.cos(a) * 1.24, 0.65, Math.sin(a) * 1.24);
    rocket.add(noz);
  }

  // 1er étage bas légèrement patiné (3 -> 16 m) + haut blanc (16 -> 41.2 m)
  const s1Low = new THREE.Mesh(new THREE.CylinderGeometry(1.85, 1.85, 13.0, 32), sootWhiteMat);
  s1Low.position.y = 9.5;
  s1Low.castShadow = true;
  s1Low.receiveShadow = true;
  rocket.add(s1Low);

  const s1High = new THREE.Mesh(new THREE.CylinderGeometry(1.85, 1.85, 25.2, 32), whiteMat);
  s1High.position.y = 28.6;
  s1High.castShadow = true;
  s1High.receiveShadow = true;
  rocket.add(s1High);

  // Bande technique noire (raceway câble)
  const raceway = new THREE.Mesh(new THREE.BoxGeometry(0.26, 37.5, 0.16), carbonMat);
  raceway.position.set(0, 22.0, 1.86);
  rocket.add(raceway);

  // 4 jambes d'atterrissage carbone repliées le long du bas du 1er étage
  for (let i = 0; i < 4; i++) {
    const a = (i * Math.PI) / 2;
    const leg = new THREE.Mesh(new THREE.BoxGeometry(0.95, 8.6, 0.28), carbonMat);
    leg.position.set(Math.cos(a) * 2.02, 7.2, Math.sin(a) * 2.02);
    leg.rotation.y = -a + Math.PI / 2;
    leg.rotation.x = 0.055;
    leg.castShadow = true;
    rocket.add(leg);
  }

  // Inter-étage noir emblématique (41.2 -> 47.6 m)
  const interstage = new THREE.Mesh(new THREE.CylinderGeometry(1.86, 1.86, 6.4, 32), carbonMat);
  interstage.position.y = 44.4;
  interstage.castShadow = true;
  rocket.add(interstage);

  // 4 grid fins titane repliés contre le haut de l'inter-étage
  for (let i = 0; i < 4; i++) {
    const a = (i * Math.PI) / 2 + Math.PI / 4;
    const gf = new THREE.Mesh(new THREE.BoxGeometry(1.35, 1.85, 0.22), titaniumMat);
    gf.position.set(Math.cos(a) * 2.05, 45.2, Math.sin(a) * 2.05);
    gf.rotation.y = -a + Math.PI / 2;
    gf.castShadow = true;
    rocket.add(gf);
  }

  // 2e étage blanc (47.6 -> 57.2 m)
  const stage2 = new THREE.Mesh(new THREE.CylinderGeometry(1.85, 1.85, 9.6, 32), whiteMat);
  stage2.position.y = 52.4;
  stage2.castShadow = true;
  rocket.add(stage2);

  // Coiffe bulbeuse 5,2 m (57.2 -> 70.0 m)
  const fairingPts = [
    new THREE.Vector2(1.85, 0.0),
    new THREE.Vector2(2.6, 2.2),
    new THREE.Vector2(2.6, 7.4),
    new THREE.Vector2(2.15, 10.2),
    new THREE.Vector2(1.1, 12.1),
    new THREE.Vector2(0.02, 12.8),
  ];
  const fairing = new THREE.Mesh(new THREE.LatheGeometry(fairingPts, 32), whiteMat);
  fairing.position.y = 57.2;
  fairing.castShadow = true;
  rocket.add(fairing);

  root.add(rocket);

  // Strongback (tour érecteur-transporteur) sur la gauche
  const strongback = buildLatticeTower(63.5, 4.6, 0x8a95a5, 0x64748b, 14);
  strongback.position.set(-7.6, baseY, 0);
  root.add(strongback);

  // Bras supérieur et ombilical du Strongback
  const cradleMat = new THREE.MeshStandardMaterial({ color: 0xcbd5e1, roughness: 0.45, metalness: 0.5 });
  const upperArm = new THREE.Mesh(new THREE.BoxGeometry(6.2, 1.2, 3.2), cradleMat);
  upperArm.position.set(-4.3, baseY + 56.5, 0);
  upperArm.castShadow = true;
  const midArm = new THREE.Mesh(new THREE.BoxGeometry(5.6, 0.85, 1.8), cradleMat);
  midArm.position.set(-4.6, baseY + 42.5, 0);
  root.add(upperArm, midArm);

  return { group: root, ventOrigin: new THREE.Vector3(-2.1, baseY + 43.0, 0.5) };
}

/** Construit le Micro-lanceur générique N2 (19 m × 1,6 m) + tour ombilicale rouge/blanc (22 m). */
function buildGeneriquePadAssembly(): { group: THREE.Group; ventOrigin: THREE.Vector3 } {
  const root = new THREE.Group();
  const baseY = 2.0;
  root.add(buildPadComplex(18, baseY));

  const whiteMat = new THREE.MeshStandardMaterial({ color: 0xeaf2fb, roughness: 0.34, metalness: 0.14 });
  const accentBlueMat = new THREE.MeshStandardMaterial({ color: 0x0ea5e9, roughness: 0.4, metalness: 0.25 });
  const darkMat = new THREE.MeshStandardMaterial({ color: 0x1e293b, roughness: 0.45, metalness: 0.5 });
  const nozzleMat = new THREE.MeshStandardMaterial({ color: 0x334155, roughness: 0.3, metalness: 0.82 });

  const rocket = new THREE.Group();
  rocket.position.y = baseY + 0.55;

  // Mono-tuyère LOX/CH4 + 2 vérins EMA visibles
  const noz = new THREE.Mesh(new THREE.CylinderGeometry(0.28, 0.52, 1.25, 20), nozzleMat);
  noz.position.y = 0.65;
  noz.castShadow = true;
  rocket.add(noz);

  const emaMat = new THREE.MeshStandardMaterial({ color: 0xf59e0b, roughness: 0.35, metalness: 0.7 });
  for (const s of [-1, 1]) {
    const strut = new THREE.Mesh(new THREE.CylinderGeometry(0.055, 0.055, 1.15, 8), emaMat);
    strut.position.set(s * 0.54, 1.2, 0);
    strut.rotation.z = s * 0.28;
    rocket.add(strut);
  }

  // Jupe moteur / baie TVC (1.2 -> 2.7 m)
  const skirt = new THREE.Mesh(new THREE.CylinderGeometry(0.8, 0.82, 1.5, 28), darkMat);
  skirt.position.y = 1.95;
  skirt.castShadow = true;
  rocket.add(skirt);

  // Corps principal réservoirs CH4 + LOX (2.7 -> 13.8 m)
  const body = new THREE.Mesh(new THREE.CylinderGeometry(0.8, 0.8, 11.1, 32), whiteMat);
  body.position.y = 8.25;
  body.castShadow = true;
  body.receiveShadow = true;
  rocket.add(body);

  // Anneau bleu cyan d'identification + case IMU/GNC sombre (13.8 -> 15.2 m)
  const band = new THREE.Mesh(new THREE.CylinderGeometry(0.81, 0.81, 0.55, 32), accentBlueMat);
  band.position.y = 10.6;
  rocket.add(band);

  const avionics = new THREE.Mesh(new THREE.CylinderGeometry(0.805, 0.805, 1.35, 32), darkMat);
  avionics.position.y = 14.48;
  avionics.castShadow = true;
  rocket.add(avionics);

  // Coiffe ogivale fine (15.15 -> 19.0 m)
  const ogivePts = [
    new THREE.Vector2(0.8, 0.0),
    new THREE.Vector2(0.76, 1.0),
    new THREE.Vector2(0.58, 2.2),
    new THREE.Vector2(0.3, 3.25),
    new THREE.Vector2(0.015, 3.85),
  ];
  const fairing = new THREE.Mesh(new THREE.LatheGeometry(ogivePts, 28), whiteMat);
  fairing.position.y = 15.15;
  fairing.castShadow = true;
  rocket.add(fairing);

  root.add(rocket);

  // Tour ombilicale 22 m rouge/blanc caractéristique (dégagement de tour)
  const tower = buildLatticeTower(22.0, 2.3, 0xdc2626, 0xf1f5f9, 10);
  tower.position.set(-4.35, baseY, 0);
  root.add(tower);

  // Bras ombilical rétractable
  const arm = new THREE.Mesh(
    new THREE.BoxGeometry(3.55, 0.38, 0.55),
    new THREE.MeshStandardMaterial({ color: 0xe2e8f0, roughness: 0.45, metalness: 0.5 }),
  );
  arm.position.set(-2.35, baseY + 14.6, 0);
  arm.castShadow = true;
  root.add(arm);

  return { group: root, ventOrigin: new THREE.Vector3(-0.85, baseY + 14.6, 0.25) };
}

/** Monte le fond 3D interactif plein écran sur pas de tir avec OrbitControls, cycle jour/nuit et pluie d'étoiles. */
export function mountPadHero3D(
  container: HTMLElement,
  initialVehicle: PadHeroVehicleId,
  options: PadHeroOptions = {},
): PadHeroController {
  const scene = new THREE.Scene();
  const fog = new THREE.FogExp2(0x6e8da8, 0.00068);
  scene.fog = fog;

  const camera = new THREE.PerspectiveCamera(
    36,
    Math.max(container.clientWidth, 1) / Math.max(container.clientHeight, 1),
    0.4,
    3000,
  );

  const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  renderer.setSize(container.clientWidth, container.clientHeight);
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.08;
  container.innerHTML = '';
  container.appendChild(renderer.domElement);

  // Ciel dynamique jour/coucher/nuit + étoiles fixes + pluie d'étoiles filantes
  const sky = createCoastalSkyDome();
  scene.add(sky.mesh);
  const starfield = createNightStarfield();
  scene.add(starfield.points);
  const meteorShower = createMeteorShower();
  scene.add(meteorShower.group);

  const hemi = new THREE.HemisphereLight(0xbbe0ff, 0x384654, 0.95);
  scene.add(hemi);

  const sun = new THREE.DirectionalLight(0xfff4e0, 2.35);
  sun.position.set(110, 95, 75);
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  sun.shadow.camera.near = 10;
  sun.shadow.camera.far = 340;
  sun.shadow.camera.left = -90;
  sun.shadow.camera.right = 90;
  sun.shadow.camera.top = 110;
  sun.shadow.camera.bottom = -40;
  scene.add(sun);

  const rimLight = new THREE.DirectionalLight(0x60a5fa, 0.55);
  rimLight.position.set(-80, 40, -60);
  scene.add(rimLight);

  // Projecteurs nocturnes du pas de tir (s'allument automatiquement au coucher du soleil !)
  const flood1 = new THREE.PointLight(0xe0f2fe, 0, 220, 1.35);
  flood1.position.set(26, 22, 30);
  const flood2 = new THREE.PointLight(0xfff3d6, 0, 220, 1.35);
  flood2.position.set(-22, 18, 24);
  const floodTop = new THREE.PointLight(0xbae6fd, 0, 180, 1.4);
  floodTop.position.set(18, 62, 24);
  scene.add(flood1, flood2, floodTop);

  // Construction des deux ensembles lanceur + pas de tir
  const f9 = buildFalcon9PadAssembly();
  const gen = buildGeneriquePadAssembly();
  scene.add(f9.group, gen.group);

  // Nuage discret de dégazage cryogénique LOX animé
  const vaporGroup = new THREE.Group();
  const vaporPuffs: { mesh: THREE.Mesh; phase: number; speed: number }[] = [];
  const puffGeo = new THREE.SphereGeometry(1, 10, 10);
  for (let i = 0; i < 14; i++) {
    const mat = new THREE.MeshBasicMaterial({
      color: 0xe6f2ff,
      transparent: true,
      opacity: 0.22,
      depthWrite: false,
    });
    const m = new THREE.Mesh(puffGeo, mat);
    vaporGroup.add(m);
    vaporPuffs.push({ mesh: m, phase: i / 14, speed: 0.22 + (i % 3) * 0.04 });
  }
  scene.add(vaporGroup);

  const controls = new OrbitControls(camera, renderer.domElement);
  controls.enableDamping = true;
  controls.dampingFactor = 0.06;
  controls.enableZoom = true;
  controls.enablePan = true;
  controls.enableRotate = true;
  controls.maxPolarAngle = Math.PI * 0.492;
  controls.autoRotate = true;
  controls.autoRotateSpeed = 0.35;

  let currentVehicle: PadHeroVehicleId = initialVehicle;
  let leftOverlayPx = 470;

  // Transition douce de la caméra lors du changement de lanceur ou Reset
  let animCam = false;
  const desiredPos = new THREE.Vector3();
  const desiredTarget = new THREE.Vector3();

  controls.addEventListener('start', () => {
    // Dès que l'utilisateur prend la main à la souris, on stoppe la transition auto
    animCam = false;
  });

  function applyViewOffset(): void {
    const w = Math.max(container.clientWidth, 1);
    const h = Math.max(container.clientHeight, 1);
    camera.aspect = w / h;
    // Décale optiquement le centre de la caméra vers la droite pour que la fusée trône
    // bien en grand dans l'espace libre à droite du panneau Bibliothèque
    if (w > 980 && leftOverlayPx > 0) {
      const shiftX = -Math.round(leftOverlayPx * 0.44);
      camera.setViewOffset(w, h, shiftX, 0, w, h);
    } else {
      camera.clearViewOffset();
    }
    camera.updateProjectionMatrix();
  }

  function applyVehicle(vId: PadHeroVehicleId, instant = false): void {
    currentVehicle = vId;
    f9.group.visible = vId === 'veh-falcon9-b5';
    gen.group.visible = vId === 'veh-generique-n2';
    const preset = CAMERA_PRESETS[vId];
    controls.minDistance = preset.minDist;
    controls.maxDistance = preset.maxDist;
    desiredPos.copy(preset.pos);
    desiredTarget.copy(preset.target);
    if (instant) {
      camera.position.copy(preset.pos);
      controls.target.copy(preset.target);
      controls.update();
      animCam = false;
    } else {
      animCam = true;
    }
  }

  applyViewOffset();
  applyVehicle(initialVehicle, true);

  // État du cycle Jour / Coucher de soleil / Nuit étoilée
  let timeOfDayHours = options.initialTimeHours ?? 17.65; // démarre à 17h39 pour voir le soleil se coucher puis la pluie d'étoiles
  let autoCycle = options.initialAutoCycle ?? true;
  const AUTO_CYCLE_HOURS_PER_SEC = 0.22; // 24 h en ~109 s (~15 s de coucher de soleil puis nuit étoilée)
  let uiNotifyAccum = 0;

  const smoothstep = (e0: number, e1: number, x: number): number => {
    const t = Math.max(0, Math.min(1, (x - e0) / (e1 - e0)));
    return t * t * (3 - 2 * t);
  };

  const cDayFog = new THREE.Color(0x6e8da8);
  const cTwiFog = new THREE.Color(0x6b3a3a);
  const cNitFog = new THREE.Color(0x091324);
  const cSunNoon = new THREE.Color(0xfff6e5);
  const cSunSet = new THREE.Color(0xff6b2b);
  const cHemiDay = new THREE.Color(0xbbe0ff);
  const cHemiTwi = new THREE.Color(0xff9a62);
  const cHemiNit = new THREE.Color(0x1e3a5f);
  const sunDirTmp = new THREE.Vector3();
  let currentNightFactor = 0;

  function applyAtmosphereForHour(hour: number): void {
    // 06:00 = lever (angle 0), 12:00 = zénith (π/2), 18:00 = coucher (π), 00:00 = minuit (3π/2)
    const angle = ((hour - 6.0) / 24.0) * Math.PI * 2.0;
    // Trajectoire solaire passant au-dessus puis plongeant derrière l'horizon marin en face de la caméra au coucher
    const elev = Math.sin(angle) * 0.78;
    const horiz = Math.cos(angle);
    sunDirTmp.set(-horiz * 0.72 + 0.15, elev, -0.68 - horiz * 0.25).normalize();

    const dayFactor = smoothstep(-0.07, 0.24, sunDirTmp.y);
    const twilightFactor = smoothstep(-0.17, 0.02, sunDirTmp.y) * smoothstep(0.28, 0.03, sunDirTmp.y);
    const nightFactor = 1.0 - smoothstep(-0.14, 0.08, sunDirTmp.y);
    currentNightFactor = nightFactor;

    sky.uniforms.uSunDir.value.copy(sunDirTmp);
    sky.uniforms.uDay.value = dayFactor;
    sky.uniforms.uTwilight.value = twilightFactor;
    sky.uniforms.uNight.value = nightFactor;

    // Étoiles fixes
    starfield.material.opacity = nightFactor * 0.92;

    // Lumière solaire directionnelle
    sun.position.copy(sunDirTmp).multiplyScalar(170);
    sun.intensity = Math.max(0.0, dayFactor * 2.35 + twilightFactor * 1.15);
    sun.color.copy(cSunSet).lerp(cSunNoon, smoothstep(0.02, 0.30, sunDirTmp.y));

    // Lumière hémisphérique & contre-jour bleu lunaire la nuit
    hemi.color.copy(cHemiNit).lerp(cHemiDay, dayFactor).lerp(cHemiTwi, twilightFactor * 0.65);
    hemi.intensity = 0.26 + dayFactor * 0.72 + twilightFactor * 0.18;
    rimLight.intensity = 0.35 + nightFactor * 0.45;

    // Projecteurs du pas de tir (intensité adaptée à l'échelle du véhicule)
    const isF9 = currentVehicle === 'veh-falcon9-b5';
    const floodBoost = isF9 ? 1.0 : 0.42;
    flood1.position.set(isF9 ? 26 : 10, isF9 ? 22 : 8, isF9 ? 30 : 12);
    flood2.position.set(isF9 ? -22 : -9, isF9 ? 18 : 7, isF9 ? 24 : 10);
    floodTop.position.set(isF9 ? 18 : 7, isF9 ? 62 : 19, isF9 ? 24 : 10);
    const floodOn = smoothstep(0.15, 0.75, nightFactor + twilightFactor * 0.45);
    flood1.intensity = floodOn * 2100 * floodBoost;
    flood2.intensity = floodOn * 1450 * floodBoost;
    floodTop.intensity = floodOn * 1350 * floodBoost;

    // Brouillard atmosphérique cohérent avec l'heure
    fog.color.copy(cNitFog).lerp(cDayFog, dayFactor).lerp(cTwiFog, twilightFactor * 0.72);
    renderer.toneMappingExposure = 0.96 + dayFactor * 0.14 + twilightFactor * 0.08;
  }

  applyAtmosphereForHour(timeOfDayHours);

  let rafId = 0;
  let disposed = false;
  const clock = new THREE.Clock();

  const tick = () => {
    if (disposed) return;
    rafId = requestAnimationFrame(tick);
    const dt = Math.min(clock.getDelta(), 0.05);
    sky.uniforms.uTime.value += dt;

    if (autoCycle) {
      timeOfDayHours = (timeOfDayHours + dt * AUTO_CYCLE_HOURS_PER_SEC) % 24.0;
      applyAtmosphereForHour(timeOfDayHours);
      uiNotifyAccum += dt;
      if (uiNotifyAccum >= 0.12) {
        uiNotifyAccum = 0;
        options.onTimeChange?.(timeOfDayHours);
      }
    }

    // Pluie d'étoiles filantes la nuit
    meteorShower.update(dt, currentNightFactor);

    if (animCam) {
      camera.position.lerp(desiredPos, 0.085);
      controls.target.lerp(desiredTarget, 0.085);
      if (camera.position.distanceTo(desiredPos) < 0.15 && controls.target.distanceTo(desiredTarget) < 0.1) {
        animCam = false;
      }
    }

    // Animation douce du panache cryogénique LOX porté par la brise côtière
    const origin = currentVehicle === 'veh-falcon9-b5' ? f9.ventOrigin : gen.ventOrigin;
    const scaleBase = currentVehicle === 'veh-falcon9-b5' ? 1.15 : 0.42;
    for (const puff of vaporPuffs) {
      puff.phase = (puff.phase + dt * puff.speed) % 1.0;
      const p = puff.phase;
      puff.mesh.position.set(
        origin.x + p * 8.5 * scaleBase,
        origin.y + Math.sin(p * Math.PI) * 1.4 * scaleBase - p * 1.1 * scaleBase,
        origin.z + Math.cos(p * 4.5) * 0.8 * scaleBase,
      );
      const r = (0.45 + p * 2.1) * scaleBase;
      puff.mesh.scale.set(r * 1.35, r * 0.85, r);
      (puff.mesh.material as THREE.MeshBasicMaterial).opacity =
        Math.sin(p * Math.PI) * (0.14 + (1.0 - currentNightFactor) * 0.12);
    }

    controls.update();
    renderer.render(scene, camera);
  };
  tick();

  const onResize = () => {
    if (disposed) return;
    renderer.setSize(container.clientWidth, container.clientHeight);
    applyViewOffset();
  };
  window.addEventListener('resize', onResize);

  return {
    setVehicle: (vId) => {
      if (vId !== currentVehicle) {
        applyVehicle(vId, false);
        applyAtmosphereForHour(timeOfDayHours);
      }
    },
    resetCamera: () => applyVehicle(currentVehicle, false),
    setAutoRotate: (enabled) => {
      controls.autoRotate = enabled;
    },
    isAutoRotate: () => controls.autoRotate,
    setLeftOverlayWidthPx: (px) => {
      leftOverlayPx = px;
      applyViewOffset();
    },
    setTimeOfDay: (hours) => {
      timeOfDayHours = ((hours % 24) + 24) % 24;
      applyAtmosphereForHour(timeOfDayHours);
      options.onTimeChange?.(timeOfDayHours);
    },
    getTimeOfDay: () => timeOfDayHours,
    setDayCycleAuto: (enabled) => {
      autoCycle = enabled;
    },
    isDayCycleAuto: () => autoCycle,
    dispose: () => {
      disposed = true;
      cancelAnimationFrame(rafId);
      window.removeEventListener('resize', onResize);
      controls.dispose();
      renderer.dispose();
    },
  };
}
