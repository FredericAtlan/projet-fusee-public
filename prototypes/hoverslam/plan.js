/* Modèle plan du freinage final (hoverslam) : position horizontale x, altitude z, tangage θ.
 * Conventions : z vers le haut ; θ = inclinaison de l'axe de l'étage par rapport à la verticale, positive vers +x ;
 * δ = braquage du cardan moteur (poussée orientée selon θ + δ). Le moteur est à lMoteur sous le centre de masse.
 *   dx/dt = vx                dvx/dt = (T sin(θ+δ) + Dx) / m
 *   dz/dt = vz                dvz/dt = (T cos(θ+δ) + Dz) / m − g
 *   dθ/dt = ω                 dω/dt  = − T lMoteur sin δ / I        (I = m L² / 12, tige uniforme : hypothèse)
 *   dm/dt = − T / (Isp g0)    D = − ½ ρ |v_air| v_air Cd A          (v_air = vitesse par rapport au vent)
 * Sans décalage, sans vent et à θ = 0, ce modèle se réduit exactement au modèle 1D (hoverslam.js) : c'est un contrôle.
 * Valeurs par défaut : ordres de grandeur publics ou hypothèses (voir connaissances/27 et 28).
 * Utilisable dans le navigateur (window.HoverslamPlan) et sous Node (module.exports). */
(function (racine) {
  'use strict';
  const G0 = 9.80665, DEG = Math.PI / 180;

  function parametresParDefaut() {
    return {
      h0: 4000,            // altitude de départ [m]
      x0: 150,             // décalage horizontal par rapport au centre de la barge [m]
      v0: -250,            // vitesse verticale de départ [m/s]
      vx0: -5,             // vitesse horizontale de départ [m/s]
      theta0: 2,           // inclinaison de départ [°]
      vent: 0,             // vent horizontal constant [m/s], positif vers +x (hypothèse : uniforme en altitude)
      masse: 30000,        // [kg] (hypothèse)
      ergols: 6000,        // [kg] (hypothèse)
      Tmax: 845000,        // [N] (ordre de grandeur public, un moteur)
      isp: 282,            // [s] (ordre de grandeur public)
      ralenti: 0.57,       // poussée minimale / maximale (sources : 40 à 57 %)
      trainee: true,
      Cd: 0.8,             // (hypothèse)
      A: 10.75,            // surface frontale, diamètre 3,7 m [m²]
      L: 41,               // longueur de l'étage [m] (ordre de grandeur public)
      lMoteur: 15,         // distance centre de masse → cardan [m] (hypothèse)
      cardanMax: 5,        // braquage maximal du cardan [°] (hypothèse)
      inclinaisonMax: 12,  // inclinaison maximale permise par le guidage [°] (hypothèse)
      mode: 'guidage',     // 'manuel' ou 'guidage'
      hAllumage: 1700,     // manuel : altitude d'allumage [m]
      poussee: 1.0,        // manuel : fraction de Tmax
      couloir: 0.5,        // guidage : position de l'allumage dans le couloir [ralenti ; plein gaz]
      estimation: true,    // guidage : correction de la masse par l'accéléromètre
      guidageLateral: true,// guidage : viser la barge (sinon on ne corrige que la verticale)
      erreurMasse: 0,
      erreurPoussee: 0,
      demiBarge: 25,       // demi-largeur utile du pont [m] (ordre de grandeur public : pont ≈ 52 m de large)
      vContactMax: 3,      // [m/s] (hypothèse)
      vLatMax: 1.5,        // vitesse horizontale maximale au contact [m/s] (hypothèse)
      inclContactMax: 5,   // inclinaison maximale au contact [°] (hypothèse)
      loiLaterale: 'ressort', // 'ressort' (amorti, lent) ou 'zemzev' (temps restant)
      wLat: 0.45, zetaLat: 0.9, // loi « ressort » : pulsation [rad/s] et amortissement
      avanceLaterale: 3,   // loi « zemzev » : finir le déplacement latéral tant de secondes avant le contact [s]
      zRedressement: 100,  // sous cette altitude, l'inclinaison permise diminue jusqu'au contact [m]
      wn: 2, zeta: 0.8,    // dynamique voulue pour la tenue d'attitude [rad/s], [-]
      dt: 0.01,
      tMax: 200
    };
  }

  function densite(z) { return 1.225 * Math.exp(-Math.max(z, 0) / 8500); }

  function trainee(P, z, vx, vz) {
    if (!P.trainee) return [0, 0];
    const ax = vx - P.vent, az = vz, n = Math.hypot(ax, az);
    const k = -0.5 * densite(z) * n * P.Cd * P.A;
    return [k * ax, k * az];
  }

  const borne = (x, a, b) => Math.max(a, Math.min(b, x));

  function simuler(P) {
    const dt = P.dt, mReel0 = P.masse * (1 + P.erreurMasse);
    const TmaxReel = P.Tmax * (1 + P.erreurPoussee);
    let x = P.x0, z = P.h0, vx = P.vx0, vz = P.v0, th = P.theta0 * DEG, om = 0, m = mReel0;
    let t = 0, allume = false, coupe = false, f = 0, delta = 0, phi = 0, kMasse = 1;
    const noms = ['t', 'x', 'z', 'vx', 'vz', 'th', 'f', 'delta', 'phi', 'm', 'Dx', 'Dz', 'sx', 'sz', 'kMasse'];
    const out = {}; for (const n of noms) out[n] = [];
    const ev = { tAllumage: null, hAllumage: null, vAllumage: null, hArret: null, tArret: null, panneErgols: false };
    let consommes = 0;

    const deriv = (s, T, dl) => {
      const [, zz, vvx, vvz, tth, oom, mm] = s;
      const [Dx, Dz] = trainee(P, zz, vvx, vvz);
      const I = mm * P.L * P.L / 12;
      return [vvx, vvz, (T * Math.sin(tth + dl) + Dx) / mm, (T * Math.cos(tth + dl) + Dz) / mm - G0,
              oom, -T * P.lMoteur * Math.sin(dl) / I, -T / (P.isp * G0)];
    };

    for (let k = 0; t <= P.tMax; k++) {
      const [Dx, Dz] = trainee(P, z, vx, vz);
      // ------------------------------------------------ correction de masse par l'accéléromètre (force spécifique)
      const n = out.t.length;
      if (P.mode === 'guidage' && P.estimation && allume && !coupe && n > 0 && out.f[n - 1] > 0) {
        const fp = out.f[n - 1], dir = out.th[n - 1] + out.delta[n - 1];
        const Tn = fp * P.Tmax;
        const attendu = Math.hypot(Tn * Math.sin(dir) + out.Dx[n - 1], Tn * Math.cos(dir) + out.Dz[n - 1]);
        const mesure = Math.hypot(out.sx[n - 1], out.sz[n - 1]);
        const kVu = (attendu / mesure) / (out.m[n - 1] / (1 + P.erreurMasse));
        if (isFinite(kVu)) kMasse += (kVu - kMasse) * Math.min(1, dt / 0.3);
      }
      const mEst = kMasse * m / (1 + P.erreurMasse);

      // ------------------------------------------------ allumage (même critère que le modèle 1D, sur la verticale)
      if (!allume && !coupe) {
        if (P.mode === 'manuel') allume = z <= P.hAllumage;
        else {
          const aReq = (vz * vz) / (2 * Math.max(z, 0.1));
          const aMax = P.Tmax / mEst - G0;
          const aMin = (P.ralenti * P.Tmax + Math.abs(Dz)) / mEst - G0;
          allume = vz < 0 && aReq >= aMin + P.couloir * (aMax - aMin);
        }
        if (allume) { ev.tAllumage = t; ev.hAllumage = z; ev.vAllumage = vz; }
      }

      // ------------------------------------------------ guidage et pilotage
      if (allume && !coupe) {
        if (P.mode === 'manuel') { f = borne(P.poussee, P.ralenti, 1); phi = 0; }
        else {
          const aZ = (vz * vz) / (2 * Math.max(z, 0.1));                 // décélération verticale voulue
          let aX = 0;
          if (P.guidageLateral) {
            if (P.loiLaterale === 'zemzev') {
              // ZEM/ZEV : viser x = 0 et vx = 0 au temps restant tgo (freinage vertical constant), fini
              // « avanceLaterale » secondes avant le contact pour toucher droit.
              const tgo = Math.max(2 * z / Math.max(-vz, 1) - P.avanceLaterale, 1);
              aX = -6 * x / (tgo * tgo) - 4 * vx / tgo;
            } else {
              // Ressort amorti vers la barge : pulsation wLat lente devant celle de l'attitude (le cardan ne peut
              // pas incliner l'étage plus vite), donc pas de dépassement.
              aX = -P.wLat * P.wLat * x - 2 * P.zetaLat * P.wLat * vx;
            }
          }
          const Fx = mEst * aX - Dx, Fz = mEst * (aZ + G0) - Dz;
          // inclinaison permise : pleine au-dessus de zRedressement, réduite près du sol pour toucher droit
          const iMax = P.inclinaisonMax * DEG * borne(z / P.zRedressement, 0.15, 1);
          phi = borne(Math.atan2(Fx, Fz), -iMax, iMax);
          f = borne(Fz / Math.cos(phi) / P.Tmax, P.ralenti, 1);          // priorité à la verticale
        }
        // tenue d'attitude : PD sur l'écart θ − φ, gains recalculés selon la poussée (ωn et ζ voulus)
        const b = f * P.Tmax * P.lMoteur / (mEst * P.L * P.L / 12);
        delta = b > 0 ? borne((P.wn * P.wn * (th - phi) + 2 * P.zeta * P.wn * om) / b, -P.cardanMax * DEG, P.cardanMax * DEG) : 0;
        if (vz >= 0) { coupe = true; f = 0; delta = 0; ev.hArret = z; ev.tArret = t; }
        if (consommes >= P.ergols) { coupe = true; f = 0; delta = 0; ev.panneErgols = true; }
      } else { f = 0; delta = 0; }
      const T = f * TmaxReel;

      const sx = (T * Math.sin(th + delta) + Dx) / m, sz = (T * Math.cos(th + delta) + Dz) / m;
      const ligne = [t, x, z, vx, vz, th, f, delta, phi, m, Dx, Dz, sx, sz, kMasse];
      noms.forEach((nn, i) => out[nn].push(ligne[i]));
      if (z <= 0 && k > 0) break;

      // ------------------------------------------------ pas RK4 (raccourci pour allumer pile à l'altitude choisie)
      let dtk = dt;
      if (P.mode === 'manuel' && !allume && !coupe && vz < 0 && z > P.hAllumage) {
        const tau = (z - P.hAllumage) / -vz;
        if (tau < dt) dtk = Math.max(tau, 1e-6);
      }
      const s = [x, z, vx, vz, th, om, m];
      const add = (a, b, c) => a.map((ai, i) => ai + c * b[i]);
      const k1 = deriv(s, T, delta), k2 = deriv(add(s, k1, dtk / 2), T, delta);
      const k3 = deriv(add(s, k2, dtk / 2), T, delta), k4 = deriv(add(s, k3, dtk), T, delta);
      const sN = s.map((si, i) => si + dtk / 6 * (k1[i] + 2 * k2[i] + 2 * k3[i] + k4[i]));
      consommes += m - sN[6];
      if (sN[1] <= 0) {                                   // contact : interpolation linéaire sur le pas
        const r = z / (z - sN[1]);
        const sC = s.map((si, i) => si + r * (sN[i] - si));
        [x, z, vx, vz, th, om, m] = sC; z = 0; t += r * dtk;
        const l2 = [t, x, 0, vx, vz, th, f, delta, phi, m, Dx, Dz, sx, sz, kMasse];
        noms.forEach((nn, i) => out[nn].push(l2[i]));
        break;
      }
      [x, z, vx, vz, th, om, m] = sN; t += dtk;
    }

    const i = out.t.length - 1;
    const vContact = out.vz[i], auSol = out.z[i] <= 0;
    let issue;
    if (!auSol) issue = 'temps';
    else if (Math.abs(vContact) > P.vContactMax)
      issue = ev.hArret !== null ? 'retombe' : ev.tAllumage === null ? 'sans_allumage' : 'ecrase';
    else if (Math.abs(out.x[i]) > P.demiBarge) issue = 'hors_barge';
    else if (Math.abs(out.th[i]) > P.inclContactMax * DEG || Math.abs(out.vx[i]) > P.vLatMax) issue = 'bascule';
    else issue = 'pose';
    out.resultat = {
      issue, vContact, xContact: out.x[i], vxContact: out.vx[i], thContact: out.th[i] / DEG, ...ev,
      consommes: mReel0 - out.m[i],
      dureeCombustion: ev.tAllumage === null ? 0 : (ev.tArret ?? out.t[i]) - ev.tAllumage,
      tFin: out.t[i]
    };
    return out;
  }

  // Altitude d'allumage idéale en manuel (verticale seule, modèle nominal) : même dichotomie que le modèle 1D.
  function allumageIdeal(P) {
    const Q = Object.assign({}, P, { mode: 'manuel', erreurMasse: 0, erreurPoussee: 0 });
    const score = () => { const r = simuler(Q).resultat; return r.hArret !== null ? r.hArret : r.vContact; };
    let lo = 1, hi = P.h0; Q.hAllumage = hi; if (score() < 0) return null;
    for (let k = 0; k < 45; k++) { const mid = (lo + hi) / 2; Q.hAllumage = mid; if (score() > 0) hi = mid; else lo = mid; }
    return (lo + hi) / 2;
  }

  function couloir(P) { return { aMin: P.ralenti * P.Tmax / P.masse - G0, aMax: P.Tmax / P.masse - G0 }; }

  const api = { G0, DEG, parametresParDefaut, simuler, allumageIdeal, couloir, densite };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else racine.HoverslamPlan = api;
})(typeof window !== 'undefined' ? window : globalThis);
