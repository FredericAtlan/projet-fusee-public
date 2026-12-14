"""Simplification N2 du pas de tir : raideurs de contact, précharges et lâcher à instants prescrits.

Périmètre exact du modèle implémenté :
- 4 plots de retenue (hold-down posts) répartis à 90° sur un rayon r_pad à la base.
- Avant l'instant prescrit `release_times_s[i]` : liaison bilatérale de pénalité (raideur `k_axial`,
  amortissement `c_axial`, raideur/amortissement latéraux) plus précharge statique constante.
- Libération uniquement à heure fixe (`t >= release_times_s[i]`), avec asynchronisme paramétrable.
- Après libération : contact unilatéral anti-recontact vertical (`z_i < 0` uniquement).
- Ce module est une simplification de niveau N2 par ressorts de pénalité : il n'implémente PAS
  l'algorithme de contraintes variables de Henkel–Mar (1988) ni le déclenchement sur seuil de traction.
"""
from __future__ import annotations

import math
from dataclasses import dataclass

import numpy as np
from scipy.integrate import solve_ivp


@dataclass(frozen=True)
class HoldDownPadParams:
    """Paramètres d'une table de lancement à 4 pinces de retenue."""

    n_posts: int = 4
    r_pad_m: float = 0.95                   # Rayon d'implantation des 4 pinces [m]
    k_axial_post: float = 2.5e7             # Raideur axiale par pince [N/m]
    c_axial_post: float = 1.2e5             # Amortissement axial par pince [N*s/m]
    k_lat_post: float = 1.5e7               # Raideur latérale en mode clampé [N/m]
    c_lat_post: float = 8.0e4               # Amortissement latéral par pince [N*s/m]
    dgs_cryo_preload_n: tuple[float, float, float, float] = (8_000.0, -8_000.0, 2_000.0, -2_000.0)
    release_times_s: tuple[float, float, float, float] = (2.000, 2.000, 2.000, 2.000)

    # Dynamique lanceur simplifiée sur table (vertical z, latéral y, tangage theta, 1er mode twang eta)
    mass_kg: float = 18_500.0
    i_yy_kg_m2: float = 3.20e5
    z_cg_above_pad_m: float = 8.5           # Hauteur CG au-dessus du plan des pinces [m]
    f_twang_hz: float = 2.8                 # Fréquence 1er mode encastré-libre / twang [Hz]
    zeta_twang: float = 0.012
    phi_base_twang: float = 0.014           # Déformée modale au plan des pinces [1/sqrt(kg)]
    psi_base_twang: float = -0.0025         # Pente modale au plan des pinces [1/(m*sqrt(kg))]
    thrust_offset_m: float = 0.08           # Excentrement poussée / vent au sol créant le twang [m]
    umbilical_buzz_n: float = 650.0         # Excitation haute fréquence ombilical avant séparation [N]
    umbilical_buzz_hz: float = 38.0         # Fréquence caractéristique du buzz ombilical [Hz]
    umbilical_disconnect_z_m: float = 0.35  # Hauteur d'arrachement ombilical [m]


class PadHoldDownSystem:
    """Calculateur N2 des efforts de contact par ressorts de pénalité et lâcher à heure fixe."""

    def __init__(self, params: HoldDownPadParams | None = None) -> None:
        self.p = params or HoldDownPadParams()
        # Positions (x_i, y_i) des 4 plots dans le plan horizontal de la table (0°, 90°, 180°, 270°)
        angles = [2.0 * math.pi * i / self.p.n_posts for i in range(self.p.n_posts)]
        self.post_coords = np.array(
            [[self.p.r_pad_m * math.cos(a), self.p.r_pad_m * math.sin(a)] for a in angles],
            dtype=float,
        )

    def post_states(self, t: float) -> list[bool]:
        """Retourne True si la pince i est encore verrouillée à l'instant t."""
        return [t < t_rel for t_rel in self.p.release_times_s]

    def compute_pad_reactions(
        self,
        t: float,
        z_up: float,
        z_dot: float,
        y_lat: float,
        y_dot: float,
        theta: float,
        theta_dot: float,
        eta: float,
        eta_dot: float,
    ) -> dict[str, float | np.ndarray]:
        """Calcule les réactions verticales, latérales, le moment tangage et la force modale.

        Convention :
        - z_up = 0 correspond à l'équilibre géométrique sans charge sur la table ; z_up > 0 vers le haut.
        - theta : rotation dans le plan (y_lat, z_up) telle que le plot à x_i (bras de levier tangage)
          se déplace verticalement de z_i = z_up - x_i * theta.
        """
        p = self.p
        clamped = self.post_states(t)

        f_z_total = 0.0
        f_y_total = 0.0
        m_theta_total = 0.0
        q_eta_total = 0.0
        post_fz = np.zeros(p.n_posts, dtype=float)

        # Déplacement latéral effectif à la base (corps rigide + flexion twang)
        y_base = y_lat - p.z_cg_above_pad_m * theta + p.phi_base_twang * eta
        y_base_dot = y_dot - p.z_cg_above_pad_m * theta_dot + p.phi_base_twang * eta_dot

        for i in range(p.n_posts):
            x_i = float(self.post_coords[i, 0])  # Bras de levier dans le plan tangage
            z_i = z_up - x_i * theta
            z_i_dot = z_dot - x_i * theta_dot

            if clamped[i]:
                # Liaison bilatérale active + précharge cryogénique DGS
                fz_i = -p.k_axial_post * z_i - p.c_axial_post * z_i_dot + p.dgs_cryo_preload_n[i]
                fy_i = -p.k_lat_post * y_base - p.c_lat_post * y_base_dot
            else:
                # Après lâcher : contact unilatéral uniquement (anti-recontact si z_i < 0)
                if z_i < 0.0:
                    fz_i = max(-p.k_axial_post * z_i - p.c_axial_post * z_i_dot, 0.0)
                    fy_i = -0.25 * p.c_lat_post * y_base_dot
                else:
                    fz_i = 0.0
                    fy_i = 0.0

            post_fz[i] = fz_i
            f_z_total += fz_i
            f_y_total += fy_i
            # Moment autour du CG : fz_i agit à -x_i ; fy_i agit à z_cg sous le CG
            m_theta_total += (-x_i * fz_i) - (p.z_cg_above_pad_m * fy_i)
            q_eta_total += p.phi_base_twang * fy_i

        # Excitation ombilicale haute fréquence avant arrachement (z_up < umbilical_disconnect_z_m)
        if z_up < p.umbilical_disconnect_z_m:
            f_buzz = p.umbilical_buzz_n * math.sin(2.0 * math.pi * p.umbilical_buzz_hz * t)
            f_y_total += f_buzz
            q_eta_total += p.phi_base_twang * f_buzz

        return {
            "f_z": f_z_total,
            "f_y": f_y_total,
            "m_theta": m_theta_total,
            "q_eta": q_eta_total,
            "post_fz": post_fz,
            "n_clamped": float(sum(clamped)),
        }


def simulate_pad_liftoff_twang(
    params: HoldDownPadParams | None = None,
    thrust_max_n: float = 245_000.0,
    t_thrust_ramp_s: float = 1.6,
    t_span: tuple[float, float] = (0.0, 3.2),
    dt_out: float = 0.002,
) -> dict[str, np.ndarray]:
    """Simule la montée en poussée sur pinces, la flexion de base (twang) et le lâcher à heure fixe.

    Vecteur d'état y = [z_up, y_lat, theta, eta, z_dot, y_dot, theta_dot, eta_dot].
    Initialisé à l'équilibre statique gravitaire sur la table (z_0 = -m*g / (4*k_axial)).
    """
    p = params or HoldDownPadParams()
    pad = PadHoldDownSystem(p)
    g0 = 9.80665
    w_twang = 2.0 * math.pi * p.f_twang_hz

    def _thrust(t: float) -> float:
        if t <= 0.05:
            return 0.0
        if t >= t_thrust_ramp_s:
            return thrust_max_n
        xi = (t - 0.05) / max(t_thrust_ramp_s - 0.05, 1e-3)
        return thrust_max_n * (xi * xi * (3.0 - 2.0 * xi))

    def rhs(t: float, y: np.ndarray) -> np.ndarray:
        z_up, y_lat, theta, eta, zd, yd, thd, etad = y
        thrust = _thrust(t)
        reac = pad.compute_pad_reactions(t, z_up, zd, y_lat, yd, theta, thd, eta, etad)

        # Poussée axiale (légèrement inclinée par theta) + excentrement moteur créant le twang
        f_z_thrust = thrust * math.cos(theta)
        f_y_thrust = thrust * math.sin(theta)
        m_twang_exc = thrust * p.thrust_offset_m

        z_dd = (f_z_thrust + float(reac["f_z"]) - p.mass_kg * g0) / p.mass_kg
        y_dd = (f_y_thrust + float(reac["f_y"])) / p.mass_kg
        th_dd = (m_twang_exc + float(reac["m_theta"])) / p.i_yy_kg_m2
        eta_dd = (
            float(reac["q_eta"])
            + p.psi_base_twang * m_twang_exc
            - 2.0 * p.zeta_twang * w_twang * etad
            - (w_twang**2) * eta
        )
        return np.array([zd, yd, thd, etad, z_dd, y_dd, th_dd, eta_dd], dtype=float)

    # Équilibre statique gravitaire initial sur les 4 pinces
    z_eq = -(p.mass_kg * g0) / (p.n_posts * p.k_axial_post)
    y0 = np.array([z_eq, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0], dtype=float)

    # Découpage exact aux instants de libération distincts pour une intégration sans erreur de discontinuité
    t0, t1 = t_span
    events = sorted({t for t in p.release_times_s if t0 < t < t1})
    segments = [t0, *events, t1]

    t_list, y_list = [], []
    y_curr = y0.copy()
    for a, b in zip(segments[:-1], segments[1:]):
        n_pts = max(2, int(round((b - a) / dt_out)) + 1)
        t_seg = np.linspace(a, b, n_pts)
        sol = solve_ivp(rhs, (a, b), y_curr, method="Radau", t_eval=t_seg, rtol=1e-6, atol=1e-8)
        if not sol.success:
            raise RuntimeError(f"Échec pad_release Radau sur [{a}, {b}] : {sol.message}")
        if t_list:
            t_list.append(sol.t[1:])
            y_list.append(sol.y[:, 1:])
        else:
            t_list.append(sol.t)
            y_list.append(sol.y)
        y_curr = sol.y[:, -1].copy()

    t_all = np.concatenate(t_list)
    y_all = np.concatenate(y_list, axis=1)
    return {
        "t": t_all,
        "z_up": y_all[0],
        "y_lat": y_all[1],
        "theta_deg": np.degrees(y_all[2]),
        "theta_dot_deg_s": np.degrees(y_all[6]),
        "eta_twang": y_all[3],
        "z_dot": y_all[4],
    }
