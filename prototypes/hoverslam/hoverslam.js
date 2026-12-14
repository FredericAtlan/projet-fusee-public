/* Modèle du freinage final (hoverslam) d'un premier étage : mouvement vertical 1D.
 * États : altitude h [m], vitesse verticale v [m/s] (positive vers le haut), masse m [kg].
 *   dh/dt = v
 *   dv/dt = -g + (T + D) / m          (T poussée vers le haut, D traînée opposée à la vitesse)
 *   dm/dt = -T / (Isp g0)
 * Toutes les valeurs par défaut sont des ordres de grandeur publics ou des hypothèses (voir connaissances/27).
 * Utilisable dans le navigateur (window.Hoverslam) et sous Node (module.exports). */
(function (racine) {
  'use strict';
  const G0 = 9.80665;

  function parametresParDefaut() {
    return {
      h0: 4000,            // altitude de départ [m]
      v0: -250,            // vitesse de départ [m/s] (négative = descend)
      masse: 30000,        // masse de l'étage au début du freinage [kg] (hypothèse : sèche + résiduels)
      ergols: 6000,        // ergols disponibles pour le freinage [kg] (hypothèse)
      Tmax: 845000,        // poussée d'un moteur au niveau de la mer [N] (ordre de grandeur public)
      isp: 282,            // impulsion spécifique au sol [s] (ordre de grandeur public)
      ralenti: 0.57,       // poussée minimale / maximale (sources : 40 à 57 %)
      trainee: true,       // tenir compte de la traînée de l'air
      Cd: 0.8,             // coefficient de traînée, étage moteurs en avant (hypothèse)
      A: 10.75,            // surface frontale, diamètre 3,7 m [m²]
      mode: 'manuel',      // 'manuel' (allumage à une altitude choisie, poussée fixe) ou 'guidage' (boucle fermée)
      hAllumage: 1700,     // mode manuel : altitude d'allumage [m]
      poussee: 1.0,        // mode manuel : réglage de poussée (fraction de Tmax)
      couloir: 0.5,        // mode guidage : allumage quand le freinage nécessaire atteint cette position dans le couloir
                           // [freinage au ralenti ; freinage plein gaz] (0 = ralenti, 1 = plein gaz, 0,5 = milieu)
      estimation: true,    // mode guidage : après l'allumage, le calculateur corrige sa masse estimée
                           // à partir de l'accélération mesurée (boucle fermée sur l'accéléromètre)
      erreurMasse: 0,      // masse réelle = masse estimée × (1 + erreurMasse)
      erreurPoussee: 0,    // poussée réelle = poussée prévue × (1 + erreurPoussee)
      vContactMax: 3,      // vitesse de contact supportée par les jambes [m/s] (hypothèse)
      dt: 0.01,
      tMax: 200
    };
  }

  function densite(h) { return 1.225 * Math.exp(-Math.max(h, 0) / 8500); }

  function traineeVers_haut(P, h, v) {
    if (!P.trainee) return 0;
    return -Math.sign(v) * 0.5 * densite(h) * v * v * P.Cd * P.A;
  }

  function simuler(P) {
    const dt = P.dt, mReel0 = P.masse * (1 + P.erreurMasse);
    const TmaxReel = P.Tmax * (1 + P.erreurPoussee);
    let h = P.h0, v = P.v0, m = mReel0;
    const ergols = P.ergols;
    let t = 0, allume = false, coupe = false, f = 0;
    const out = { t: [], h: [], v: [], f: [], m: [], a: [], D: [] };
    const ev = { tAllumage: null, hAllumage: null, vAllumage: null, hArret: null, tArret: null, panneErgols: false };
    let consommes = 0;
    let kMasse = 1;                    // facteur de correction de la masse estimée (1 = on croit le modèle)
    out.kMasse = [];

    const deriv = (hh, vv, mm, T) => {
      const D = traineeVers_haut(P, hh, vv);
      return [vv, -G0 + (T + D) / mm, -T / (P.isp * G0)];
    };

    for (let k = 0; t <= P.tMax; k++) {
      const D = traineeVers_haut(P, h, v);
      // ------------------------------------------------ logique moteur (le « calculateur » raisonne sur la masse estimée)
      // Correction par l'accéléromètre : avec la poussée commandée au pas précédent, la masse « vue » vaut
      // (poussée prévue + traînée) / (a mesurée + g). Filtre du premier ordre, constante de temps 0,3 s.
      if (P.mode === 'guidage' && P.estimation && allume && !coupe && out.f.length > 0) {
        const fPrec = out.f[out.f.length - 1], aMes = out.a[out.a.length - 1];
        const mVue = (fPrec * P.Tmax + out.D[out.D.length - 1]) / (aMes + G0);
        const kVu = mVue / (out.m[out.m.length - 1] / (1 + P.erreurMasse));
        if (fPrec > 0 && isFinite(kVu)) kMasse += (kVu - kMasse) * Math.min(1, dt / 0.3);
      }
      const mEst = kMasse * m / (1 + P.erreurMasse);
      if (!allume && !coupe) {
        if (P.mode === 'manuel') {
          if (h <= P.hAllumage) allume = true;
        } else {
          const aReq = (v * v) / (2 * Math.max(h, 0.1));
          // Couloir de freinage, estimé prudemment des deux côtés :
          //  - plein gaz SANS la traînée (elle aide au début mais s'efface quand l'étage ralentit) ;
          //  - ralenti AVEC la traînée actuelle (sinon, au ralenti, l'étage freinerait plus que prévu et s'arrêterait en l'air).
          const aMaxEst = P.Tmax / mEst - G0;
          const aMinEst = (P.ralenti * P.Tmax + Math.abs(D)) / mEst - G0;
          if (v < 0 && aReq >= aMinEst + P.couloir * (aMaxEst - aMinEst)) allume = true;
        }
        if (allume) { ev.tAllumage = t; ev.hAllumage = h; ev.vAllumage = v; }
      }
      if (allume && !coupe) {
        if (P.mode === 'manuel') f = Math.max(P.ralenti, Math.min(1, P.poussee));
        else {
          const aReq = (v * v) / (2 * Math.max(h, 0.1));
          f = (mEst * (aReq + G0) - D) / P.Tmax;
          f = Math.max(P.ralenti, Math.min(1, f));
        }
        if (v >= 0) {                  // arrêté au-dessus du sol : il ne peut pas planer, le moteur s'arrête
          coupe = true; f = 0; ev.hArret = h; ev.tArret = t;
        }
        if (consommes >= ergols) { coupe = true; f = 0; ev.panneErgols = true; }
      } else f = 0;
      const T = f * TmaxReel;

      out.t.push(t); out.h.push(h); out.v.push(v); out.f.push(f); out.m.push(m);
      out.a.push(-G0 + (T + D) / m); out.D.push(D); out.kMasse.push(kMasse);
      if (h <= 0 && k > 0) break;

      // ------------------------------------------------ pas RK4 (raccourci pour allumer pile à l'altitude choisie)
      let dtk = dt;
      if (P.mode === 'manuel' && !allume && !coupe && v < 0 && h > P.hAllumage) {
        const tau = (h - P.hAllumage) / -v;
        if (tau < dt) dtk = Math.max(tau, 1e-6);
      }
      const k1 = deriv(h, v, m, T);
      const k2 = deriv(h + dtk / 2 * k1[0], v + dtk / 2 * k1[1], m + dtk / 2 * k1[2], T);
      const k3 = deriv(h + dtk / 2 * k2[0], v + dtk / 2 * k2[1], m + dtk / 2 * k2[2], T);
      const k4 = deriv(h + dtk * k3[0], v + dtk * k3[1], m + dtk * k3[2], T);
      const hN = h + dtk / 6 * (k1[0] + 2 * k2[0] + 2 * k3[0] + k4[0]);
      const vN = v + dtk / 6 * (k1[1] + 2 * k2[1] + 2 * k3[1] + k4[1]);
      const mN = m + dtk / 6 * (k1[2] + 2 * k2[2] + 2 * k3[2] + k4[2]);
      consommes += m - mN;
      if (hN <= 0) {                   // contact : interpolation linéaire sur le pas
        const r = h / (h - hN);
        t += r * dtk; v = v + r * (vN - v); h = 0; m = m + r * (mN - m);
        out.t.push(t); out.h.push(0); out.v.push(v); out.f.push(f); out.m.push(m);
        out.a.push(out.a[out.a.length - 1]); out.D.push(D); out.kMasse.push(kMasse);
        break;
      }
      h = hN; v = vN; m = mN; t += dtk;
    }

    const vContact = out.v[out.v.length - 1];
    const auSol = out.h[out.h.length - 1] <= 0;
    let issue;
    if (!auSol) issue = 'temps';
    else if (Math.abs(vContact) <= P.vContactMax) issue = 'pose';
    else if (ev.hArret !== null) issue = 'retombe';
    else if (ev.tAllumage === null) issue = 'sans_allumage';
    else issue = 'ecrase';
    out.resultat = {
      issue, vContact, ...ev,
      consommes: mReel0 - out.m[out.m.length - 1],
      dureeCombustion: ev.tAllumage === null ? 0 : (ev.tArret ?? out.t[out.t.length - 1]) - ev.tAllumage,
      tFin: out.t[out.t.length - 1]
    };
    return out;
  }

  // Score monotone en altitude d'allumage : > 0 si l'étage s'arrête au-dessus du sol (altitude d'arrêt),
  // < 0 s'il touche le sol en descendant (−vitesse de contact).
  function score(P) {
    const r = simuler(P).resultat;
    if (r.hArret !== null) return r.hArret;
    return r.vContact;              // négatif ou nul
  }

  // Altitude d'allumage idéale (mode manuel, poussée fixe), calculée sur le modèle NOMINAL (sans erreurs).
  function allumageIdeal(P) {
    const Q = Object.assign({}, P, { mode: 'manuel', erreurMasse: 0, erreurPoussee: 0 });
    let lo = 1, hi = P.h0;
    Q.hAllumage = hi; if (score(Q) < 0) return null;       // même en allumant tout de suite, il s'écrase
    for (let i = 0; i < 45; i++) {
      const mid = (lo + hi) / 2; Q.hAllumage = mid;
      if (score(Q) > 0) hi = mid; else lo = mid;
    }
    return (lo + hi) / 2;
  }

  // Formule de cours : masse constante, sans traînée.
  function formuleSimple(P) {
    const T = Math.max(P.ralenti, Math.min(1, P.poussee)) * P.Tmax;
    const a = T / P.masse - G0;
    if (a <= 0) return { a, distance: Infinity, duree: Infinity };
    const v = Math.abs(P.v0);
    return { a, distance: v * v / (2 * a), duree: v / a };
  }

  function rapportPousseePoids(P, fraction) { return fraction * P.Tmax / (P.masse * G0); }

  // Couloir de freinage (sans traînée, masse estimée) : décélérations possibles au ralenti et plein gaz.
  function couloir(P) {
    return { aMin: P.ralenti * P.Tmax / P.masse - G0, aMax: P.Tmax / P.masse - G0 };
  }

  const api = { G0, couloir, parametresParDefaut, simuler, allumageIdeal, formuleSimple, rapportPousseePoids, densite };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else racine.Hoverslam = api;
})(typeof window !== 'undefined' ? window : globalThis);
