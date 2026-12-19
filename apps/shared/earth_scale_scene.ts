import * as THREE from 'three';

import { tr } from '@projetfusee/specs';
/** Rayon terrestre mis à l'échelle pour la scène orbitale (1 unité = 10 km => R = 637,1 unités). */
export const EARTH_VIS_RADIUS = 637.1;
export const EARTH_UNITS_PER_M = 1.0 / 10_000.0; // 1 unité = 10 000 m = 10 km

const DEG2RAD = Math.PI / 180.0;
const CAPE_LAT_DEG = 28.608389;
const CAPE_LON_DEG = -80.604333;

/** Convertit (latDeg, lonDeg, altM) en coordonnées cartésiennes Three.js sur la sphère Terre (Y = pôle Nord). */
export function geodeticToEarthVis(latDeg: number, lonDeg: number, altM: number, out: THREE.Vector3): THREE.Vector3 {
  const lat = latDeg * DEG2RAD;
  const lon = lonDeg * DEG2RAD;
  const r = EARTH_VIS_RADIUS + Math.max(altM, 0.0) * EARTH_UNITS_PER_M;
  const cosLat = Math.cos(lat);
  // Convention Three.js SphereGeometry : lon=0 -> +X, +lon Est -> -Z (pour texture equirectangulaire standard)
  out.set(r * cosLat * Math.cos(lon), r * Math.sin(lat), -r * cosLat * Math.sin(lon));
  return out;
}

/** Convertit un déplacement local (eastM, northM, altM) autour du pas de tir Cap Canaveral sur la sphère courbée. */
export function localMetersToEarthVis(
  eastM: number,
  northM: number,
  altM: number,
  out: THREE.Vector3,
  originLatDeg = CAPE_LAT_DEG,
  originLonDeg = CAPE_LON_DEG,
): THREE.Vector3 {
  const rEarthM = 6_371_000.0;
  const dLatDeg = (northM / rEarthM) * (180.0 / Math.PI);
  const dLonDeg = (eastM / (rEarthM * Math.cos(originLatDeg * DEG2RAD))) * (180.0 / Math.PI);
  return geodeticToEarthVis(originLatDeg + dLatDeg, originLonDeg + dLonDeg, altM, out);
}

/** Calcule une barre d'échelle « ronde » (10 m, 20 m, 50 m, 100 m, ..., 1000 km) pour une vue orthographique. */
export function computeNiceScaleBar(metersPerPixel: number, targetPx = 110): {
  readonly meters: number;
  readonly widthPx: number;
  readonly label: string;
} {
  const rawMeters = Math.max(metersPerPixel * targetPx, 1.0);
  const exp = Math.floor(Math.log10(rawMeters));
  const pow10 = Math.pow(10, exp);
  const mant = rawMeters / pow10;
  const niceMant = mant < 1.5 ? 1 : mant < 3.5 ? 2 : mant < 7.5 ? 5 : 10;
  const meters = niceMant * pow10;
  const widthPx = Math.max(36, Math.min(180, meters / Math.max(metersPerPixel, 1e-6)));
  const label = meters >= 1000 ? `${(meters / 1000).toFixed(meters % 1000 === 0 ? 0 : 1)} km` : `${Math.round(meters)} m`;
  return { meters, widthPx, label };
}

/** Paliers d'altitude aéronautiques / spatiaux affichés en repère d'échelle. */
export interface AltitudeMilestone {
  readonly altM: number;
  readonly label: string;
  readonly color: string;
}

export const ALTITUDE_MILESTONES: readonly AltitudeMilestone[] = [
  { altM: 65, label: tr('Sortie de tour', 'Tower clearance'), color: '#94a3b8' },
  { altM: 2_000, label: tr('Nuages 2 km', 'Clouds 2 km'), color: '#bae6fd' },
  { altM: 11_000, label: 'Tropopause 11 km', color: '#38bdf8' },
  { altM: 14_000, label: 'Max-Q ~14 km', color: '#fbbf24' },
  { altM: 50_000, label: tr('Stratosphère 50 km', 'Stratosphere 50 km'), color: '#818cf8' },
  { altM: 100_000, label: 'Kármán 100 km', color: '#34d399' },
];

/**
 * Ajoute des cercles de distance concentriques multi-échelles (25 m → 200 km) et une grande grille au sol
 * dans le `worldGroup` 1:1 afin de rendre les distances immédiatement lisibles sur Y Dessus, Z Profil, X Face et 3D.
 */
export function createWorldScaleGuides(): THREE.Group {
  const grp = new THREE.Group();
  const rings: readonly { rM: number; color: number; opacity: number }[] = [
    { rM: 25, color: 0xfbbf24, opacity: 0.55 },
    { rM: 100, color: 0x38bdf8, opacity: 0.45 },
    { rM: 500, color: 0x38bdf8, opacity: 0.35 },
    { rM: 2_000, color: 0x60a5fa, opacity: 0.32 },
    { rM: 10_000, color: 0x818cf8, opacity: 0.32 },
    { rM: 50_000, color: 0x34d399, opacity: 0.35 },
    { rM: 200_000, color: 0x34d399, opacity: 0.28 },
  ];

  for (const rc of rings) {
    const segs = 96;
    const pts: THREE.Vector3[] = [];
    for (let i = 0; i <= segs; i += 1) {
      const a = (i / segs) * Math.PI * 2;
      pts.push(new THREE.Vector3(Math.cos(a) * rc.rM, 0.35, Math.sin(a) * rc.rM));
    }
    const geo = new THREE.BufferGeometry().setFromPoints(pts);
    const mat = new THREE.LineBasicMaterial({
      color: rc.color,
      transparent: true,
      opacity: rc.opacity,
      fog: false,
    });
    const line = new THREE.Line(geo, mat);
    line.frustumCulled = false;
    grp.add(line);
  }

  // Grande grille régionale (20 km × 20 km, pas 1 km) visible en mode Trajectoire & haute altitude
  const macroPts: THREE.Vector3[] = [];
  const half = 10_000;
  const step = 1_000;
  for (let x = -half; x <= half; x += step) {
    macroPts.push(new THREE.Vector3(x, 0.2, -half), new THREE.Vector3(x, 0.2, half));
    macroPts.push(new THREE.Vector3(-half, 0.2, x), new THREE.Vector3(half, 0.2, x));
  }
  const macroGeo = new THREE.BufferGeometry().setFromPoints(macroPts);
  const macroGrid = new THREE.LineSegments(
    macroGeo,
    new THREE.LineBasicMaterial({ color: 0x1e3a5f, transparent: true, opacity: 0.32, fog: false }),
  );
  macroGrid.frustumCulled = false;
  grp.add(macroGrid);

  // Plans / lignes horizontales d'altitude (repères visuels dans le plan X/Y à 2 km, 11 km, 50 km, 100 km)
  for (const ms of ALTITUDE_MILESTONES) {
    if (ms.altM < 1000) continue;
    const span = ms.altM >= 50_000 ? 400_000 : 80_000;
    const hGeo = new THREE.BufferGeometry().setFromPoints([
      new THREE.Vector3(-span * 0.2, ms.altM, 0),
      new THREE.Vector3(span, ms.altM, 0),
    ]);
    const hLine = new THREE.Line(
      hGeo,
      new THREE.LineBasicMaterial({
        color: new THREE.Color(ms.color),
        transparent: true,
        opacity: 0.22,
        fog: false,
      }),
    );
    hLine.frustumCulled = false;
    grp.add(hLine);
  }

  return grp;
}

/** Crée une texture canvas équirectangulaire haute définition (océan, continents stylisés, Floride, grille méridiens/parallèles). */
function createProceduralEarthTexture(): THREE.CanvasTexture {
  const w = 2048;
  const h = 1024;
  const cv = document.createElement('canvas');
  cv.width = w;
  cv.height = h;
  const ctx = cv.getContext('2d')!;

  // Océan profond avec léger dégradé polaire
  const grad = ctx.createLinearGradient(0, 0, 0, h);
  grad.addColorStop(0.0, '#1e3a5f');
  grad.addColorStop(0.15, '#0b2545');
  grad.addColorStop(0.5, '#09203d');
  grad.addColorStop(0.85, '#0b2545');
  grad.addColorStop(1.0, '#1e3a5f');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, w, h);

  const lonLatToXY = (lonDeg: number, latDeg: number): [number, number] => [
    ((lonDeg + 180) / 360) * w,
    ((90 - latDeg) / 180) * h,
  ];

  // Continents simplifiés (polygones lon/lat) avec tracé soigné Amérique du Nord + Floride + Caraïbes
  const landPolys: readonly (readonly [number, number][])[] = [
    // Amérique du Nord + péninsule de Floride détaillée
    [
      [-165, 65], [-140, 70], [-95, 70], [-65, 60], [-55, 50], [-67, 45], [-74, 40],
      [-76, 35], [-81, 31], [-80.5, 28.6], [-80.1, 25.4], [-81.8, 25.0], [-82.8, 28.2],
      [-84.5, 30.0], [-89, 29.5], [-97, 26], [-96, 19], [-88, 21], [-83, 10], [-78, 8],
      [-85, 10], [-105, 20], [-112, 29], [-117, 32], [-124, 42], [-125, 50], [-145, 60],
    ],
    // Cuba & Bahamas (repères Atlantique au large de Cap Canaveral)
    [[-84.8, 21.8], [-79.5, 23.0], [-74.2, 20.2], [-77.5, 19.8], [-82.5, 21.5]],
    // Amérique du Sud
    [[-78, 9], [-62, 10], [-50, 1], [-35, -6], [-40, -22], [-54, -34], [-68, -55], [-74, -46], [-71, -18], [-81, -5]],
    // Europe
    [[-9, 37], [-9, 43], [-2, 44], [-5, 48], [2, 51], [8, 54], [12, 58], [28, 70], [45, 66], [40, 46], [26, 41], [15, 38], [5, 43]],
    // Afrique
    [[-17, 15], [-6, 36], [10, 37], [32, 31], [43, 12], [51, 12], [40, -10], [28, -33], [18, -34], [12, -16], [9, 4], [-8, 5]],
    // Asie
    [[40, 46], [45, 66], [105, 73], [170, 66], [142, 52], [128, 36], [120, 23], [105, 10], [98, 16], [80, 8], [67, 24], [52, 26], [35, 36]],
    // Australie
    [[114, -22], [130, -12], [143, -11], [153, -27], [149, -38], [136, -35], [115, -34]],
    // Groenland
    [[-52, 60], [-42, 60], [-18, 70], [-20, 82], [-55, 81], [-58, 70]],
  ];

  ctx.fillStyle = '#1b4332';
  ctx.strokeStyle = '#34d399';
  ctx.lineWidth = 1.1;
  for (const poly of landPolys) {
    ctx.beginPath();
    poly.forEach(([lon, lat], i) => {
      const [x, y] = lonLatToXY(lon, lat);
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
  }

  // Grille méridiens / parallèles tous les 15°
  ctx.strokeStyle = 'rgba(56, 189, 248, 0.16)';
  ctx.lineWidth = 0.8;
  for (let lon = -180; lon <= 180; lon += 15) {
    const [x] = lonLatToXY(lon, 0);
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.lineTo(x, h);
    ctx.stroke();
  }
  for (let lat = -75; lat <= 75; lat += 15) {
    const [, y] = lonLatToXY(0, lat);
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(w, y);
    ctx.stroke();
  }

  // Calottes polaires subtiles
  ctx.fillStyle = 'rgba(226, 232, 240, 0.22)';
  ctx.fillRect(0, 0, w, 18);
  ctx.fillRect(0, h - 18, w, 18);

  const tex = new THREE.CanvasTexture(cv);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

export interface EarthTelemetrySample {
  readonly eastM: number;
  readonly northM: number;
  readonly altM: number;
  readonly pitchRad: number;
  readonly firing: boolean;
  readonly showBarge: boolean;
  readonly bargeEastM?: number;
  /** Trace complète 3D en mètres locaux (eastM, altM, -northM). */
  readonly traceWorldPts: readonly THREE.Vector3[];
}

/**
 * Scène 3D planétaire dédiée (« Terre / Orbite ») :
 * - Sphère terrestre courbée (R = 637,1 unités = 6 371 km) avec continents, Floride et Cap Canaveral ;
 * - Limbe atmosphérique fin à 100 km (ligne de Kármán) ;
 * - Marqueur pas de tir, barge ASDS, arc de trajectoire complet et marqueur fusée orienté lisible à toutes les échelles.
 */
export class EarthOrbitalView {
  readonly scene = new THREE.Scene();
  readonly target = new THREE.Vector3();

  private readonly padPos = new THREE.Vector3();
  private readonly rocketPos = new THREE.Vector3();
  private readonly upDir = new THREE.Vector3();
  private readonly eastDir = new THREE.Vector3();
  private readonly northDir = new THREE.Vector3();

  private readonly rocketMarker: THREE.Group;
  private readonly markerFlame: THREE.Mesh;
  private readonly bargeMarker: THREE.Group;
  private readonly trajLine: THREE.Line;
  private readonly trajPoints: THREE.Points;
  private readonly trajPosArr: Float32Array;
  private readonly trajPosAttr: THREE.BufferAttribute;
  private readonly trajGeom: THREE.BufferGeometry;
  private readonly maxPts = 4096;
  private readonly mcGroup = new THREE.Group();

  constructor() {
    this.scene.background = new THREE.Color(0x030712);

    // Éclairage solaire + ambiant doux
    this.scene.add(new THREE.AmbientLight(0x8cb4d8, 0.9));
    const sun = new THREE.DirectionalLight(0xfff8eb, 1.55);
    sun.position.set(1600, 900, 1400);
    this.scene.add(sun);

    // Champ d'étoiles profond
    const sCount = 1200;
    const sPos = new Float32Array(sCount * 3);
    let seed = 918273;
    const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);
    for (let i = 0; i < sCount; i += 1) {
      const th = 2 * Math.PI * rnd();
      const ph = Math.acos(2 * rnd() - 1);
      const r = 4500;
      sPos[i * 3] = r * Math.sin(ph) * Math.cos(th);
      sPos[i * 3 + 1] = r * Math.cos(ph);
      sPos[i * 3 + 2] = r * Math.sin(ph) * Math.sin(th);
    }
    const sGeo = new THREE.BufferGeometry();
    sGeo.setAttribute('position', new THREE.BufferAttribute(sPos, 3));
    this.scene.add(
      new THREE.Points(sGeo, new THREE.PointsMaterial({ color: 0xe2e8f0, size: 1.8, sizeAttenuation: false, transparent: true, opacity: 0.78 })),
    );

    // Terre sphérique texturée (R = 637.1 => 1 unité = 10 km)
    const earthTex = createProceduralEarthTexture();
    const earthMesh = new THREE.Mesh(
      new THREE.SphereGeometry(EARTH_VIS_RADIUS, 72, 48),
      new THREE.MeshStandardMaterial({ map: earthTex, roughness: 0.78, metalness: 0.08 }),
    );
    this.scene.add(earthMesh);

    // Fine couche atmosphérique bleue (100 km = +10 unités = ligne de Kármán)
    const atmoMesh = new THREE.Mesh(
      new THREE.SphereGeometry(EARTH_VIS_RADIUS + 10.0, 72, 48),
      new THREE.ShaderMaterial({
        transparent: true,
        depthWrite: false,
        side: THREE.BackSide,
        blending: THREE.AdditiveBlending,
        vertexShader: `
          varying vec3 vNormal;
          varying vec3 vViewDir;
          void main() {
            vec4 mv = modelViewMatrix * vec4(position, 1.0);
            vNormal = normalize(normalMatrix * normal);
            vViewDir = normalize(-mv.xyz);
            gl_Position = projectionMatrix * mv;
          }
        `,
        fragmentShader: `
          varying vec3 vNormal;
          varying vec3 vViewDir;
          void main() {
            float rim = pow(clamp(1.0 - abs(dot(vNormal, vViewDir)), 0.0, 1.0), 2.4);
            gl_FragColor = vec4(0.22, 0.65, 1.0, rim * 0.75);
          }
        `,
      }),
    );
    this.scene.add(atmoMesh);

    // Anneau fin de référence ligne de Kármán (+100 km au-dessus du plan de vol)
    const karmanPts: THREE.Vector3[] = [];
    for (let i = -15; i <= 95; i += 2) {
      karmanPts.push(localMetersToEarthVis(i * 10_000, 0, 100_000, new THREE.Vector3()));
    }
    this.scene.add(
      new THREE.Line(
        new THREE.BufferGeometry().setFromPoints(karmanPts),
        new THREE.LineBasicMaterial({ color: 0x34d399, transparent: true, opacity: 0.35 }),
      ),
    );

    // Marqueur Pas de tir (Cap Canaveral)
    localMetersToEarthVis(0, 0, 0, this.padPos);
    const padNormal = this.padPos.clone().normalize();
    const padPin = new THREE.Mesh(
      new THREE.SphereGeometry(1.4, 14, 14),
      new THREE.MeshBasicMaterial({ color: 0x34d399 }),
    );
    padPin.position.copy(this.padPos).addScaledVector(padNormal, 0.4);
    this.scene.add(padPin);

    // Cercles de distance sur la Terre autour de Cap Canaveral (100 km, 300 km, 600 km)
    for (const dKm of [100, 300, 600]) {
      const cPts: THREE.Vector3[] = [];
      for (let i = 0; i <= 64; i += 1) {
        const a = (i / 64) * Math.PI * 2;
        cPts.push(localMetersToEarthVis(Math.cos(a) * dKm * 1000, Math.sin(a) * dKm * 1000, 400, new THREE.Vector3()));
      }
      this.scene.add(
        new THREE.Line(
          new THREE.BufferGeometry().setFromPoints(cPts),
          new THREE.LineBasicMaterial({ color: 0x38bdf8, transparent: true, opacity: 0.2 }),
        ),
      );
    }

    // Marqueur Barge ASDS en mer (à +582 km par défaut)
    this.bargeMarker = new THREE.Group();
    const bargeRing = new THREE.Mesh(
      new THREE.RingGeometry(1.6, 2.5, 24),
      new THREE.MeshBasicMaterial({ color: 0xfbbf24, side: THREE.DoubleSide }),
    );
    this.bargeMarker.add(bargeRing);
    this.bargeMarker.visible = false;
    this.scene.add(this.bargeMarker);

    // Marqueur fusée lisible orienté (cône blanc + anneau cyan + petite flamme)
    this.rocketMarker = new THREE.Group();
    const cone = new THREE.Mesh(
      new THREE.ConeGeometry(0.95, 3.6, 12),
      new THREE.MeshBasicMaterial({ color: 0xf8fafc }),
    );
    cone.position.y = 1.8;
    this.rocketMarker.add(cone);
    const ring = new THREE.Mesh(
      new THREE.RingGeometry(1.5, 2.0, 20),
      new THREE.MeshBasicMaterial({ color: 0x38bdf8, side: THREE.DoubleSide }),
    );
    ring.rotation.x = Math.PI / 2;
    this.rocketMarker.add(ring);
    this.markerFlame = new THREE.Mesh(
      new THREE.ConeGeometry(0.7, 3.2, 10),
      new THREE.MeshBasicMaterial({ color: 0xfb923c }),
    );
    this.markerFlame.rotation.x = Math.PI;
    this.markerFlame.position.y = -1.6;
    this.rocketMarker.add(this.markerFlame);
    this.scene.add(this.rocketMarker);

    // Trace orbitale cyan pré-allouée (zéro GC)
    this.trajPosArr = new Float32Array(this.maxPts * 3);
    this.trajPosAttr = new THREE.BufferAttribute(this.trajPosArr, 3);
    this.trajGeom = new THREE.BufferGeometry();
    this.trajGeom.setAttribute('position', this.trajPosAttr);
    this.trajGeom.setDrawRange(0, 0);
    this.trajLine = new THREE.Line(
      this.trajGeom,
      new THREE.LineBasicMaterial({ color: 0x22d3ee, transparent: true, opacity: 0.95 }),
    );
    this.trajLine.frustumCulled = false;
    this.scene.add(this.trajLine);
    this.trajPoints = new THREE.Points(
      this.trajGeom,
      new THREE.PointsMaterial({ color: 0x7dd3fc, size: 3.5, sizeAttenuation: false, transparent: true, opacity: 0.85 }),
    );
    this.trajPoints.frustumCulled = false;
    this.scene.add(this.trajPoints);
    this.scene.add(this.mcGroup);

    this.target.copy(this.padPos);
  }

  /** Pack C : affiche (ou efface si null) un faisceau 3D Monte Carlo dispersé sur la Terre courbée. */
  setMonteCarloTrajectories(
    runs: readonly { readonly points: readonly { readonly eastM: number; readonly northM: number; readonly altM: number }[] }[] | null,
  ): void {
    while (this.mcGroup.children.length > 0) {
      const child = this.mcGroup.children[0]!;
      this.mcGroup.remove(child);
      if (child instanceof THREE.Line) {
        child.geometry.dispose();
        (child.material as THREE.Material).dispose();
      }
    }
    if (!runs || runs.length === 0) return;

    const tmp = new THREE.Vector3();
    runs.forEach((run, idx) => {
      const pts: THREE.Vector3[] = [];
      for (const p of run.points) {
        localMetersToEarthVis(p.eastM, p.northM, p.altM, tmp);
        pts.push(tmp.clone());
      }
      const geo = new THREE.BufferGeometry().setFromPoints(pts);
      const col = idx % 2 === 0 ? 0xfbbf24 : 0xf472b6;
      const mat = new THREE.LineBasicMaterial({ color: col, transparent: true, opacity: 0.68 });
      const line = new THREE.Line(geo, mat);
      line.frustumCulled = false;
      this.mcGroup.add(line);
    });
  }

  setTraceVisible(visible: boolean): void {
    this.trajLine.visible = visible;
    this.trajPoints.visible = visible;
  }

  /** Met à jour la position, l'orientation et l'arc orbital sur la Terre courbée. */
  update(sample: EarthTelemetrySample, cameraDistance = 180): void {
    localMetersToEarthVis(sample.eastM, sample.northM, sample.altM, this.rocketPos);
    this.upDir.copy(this.rocketPos).normalize();
    // Base locale tangente (Est, Nord, Haut) sur la sphère
    this.eastDir.set(0, 1, 0).cross(this.upDir);
    if (this.eastDir.lengthSq() < 1e-6) this.eastDir.set(1, 0, 0);
    else this.eastDir.normalize();
    this.northDir.copy(this.upDir).cross(this.eastDir).normalize();

    // Orientation du marqueur fusée selon l'inclinaison pitchRad (0 = vertical local, >0 = penché vers l'Est)
    const axisDir = this.upDir
      .clone()
      .multiplyScalar(Math.cos(sample.pitchRad))
      .addScaledVector(this.eastDir, Math.sin(sample.pitchRad))
      .normalize();
    this.rocketMarker.position.copy(this.rocketPos);
    this.rocketMarker.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), axisDir);
    // Mise à l'échelle lisible selon la distance caméra (visible de 10 km jusqu'à la Terre entière)
    const s = Math.max(0.7, Math.min(18, cameraDistance * 0.015));
    this.rocketMarker.scale.setScalar(s);
    this.markerFlame.visible = sample.firing;

    // Position barge ASDS
    this.bargeMarker.visible = sample.showBarge;
    if (sample.showBarge) {
      const bPos = localMetersToEarthVis(sample.bargeEastM ?? 582_000, 0, 500, new THREE.Vector3());
      this.bargeMarker.position.copy(bPos);
      this.bargeMarker.lookAt(bPos.clone().multiplyScalar(2));
      this.bargeMarker.scale.setScalar(Math.max(0.8, s * 0.8));
    }

    // Arc de trajectoire projeté sur la sphère courbée
    const pts = sample.traceWorldPts;
    const n = Math.min(pts.length, this.maxPts);
    const step = pts.length > this.maxPts ? pts.length / this.maxPts : 1;
    const tmp = new THREE.Vector3();
    for (let i = 0; i < n; i += 1) {
      const p = pts[Math.min(pts.length - 1, Math.floor(i * step))]!;
      // p.x = eastM, p.y = altM, p.z = -northM
      localMetersToEarthVis(p.x, -p.z, p.y, tmp);
      this.trajPosArr[i * 3] = tmp.x;
      this.trajPosArr[i * 3 + 1] = tmp.y;
      this.trajPosArr[i * 3 + 2] = tmp.z;
    }
    this.trajPosAttr.needsUpdate = true;
    this.trajGeom.setDrawRange(0, n);

    // Centre caméra entre le pas de tir et la fusée (glisse doucement avec le vol)
    this.target.copy(this.rocketPos);
  }

  /** Libère géométries, matériaux et textures de la scène planétaire (appelé par SimViewController.dispose). */
  dispose(): void {
    this.setMonteCarloTrajectories(null);
    this.scene.traverse((obj) => {
      const o = obj as THREE.Object3D & { geometry?: THREE.BufferGeometry; material?: THREE.Material | THREE.Material[] };
      o.geometry?.dispose();
      const mats = Array.isArray(o.material) ? o.material : o.material ? [o.material] : [];
      for (const m of mats) {
        (m as THREE.Material & { map?: THREE.Texture | null }).map?.dispose();
        m.dispose();
      }
    });
    this.scene.clear();
  }

  /** Position initiale recommandée pour la caméra orbitale (au-dessus de l'Atlantique face à Cap Canaveral). */
  getInitialCameraOffset(): THREE.Vector3 {
    const n = this.padPos.clone().normalize();
    const east = new THREE.Vector3(0, 1, 0).cross(n).normalize();
    const south = east.clone().cross(n).normalize();
    return n.multiplyScalar(145).addScaledVector(east, 75).addScaledVector(south, 95);
  }
}
