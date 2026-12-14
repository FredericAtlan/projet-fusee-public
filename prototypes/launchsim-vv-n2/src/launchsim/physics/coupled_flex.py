"""Dynamique couplée lanceur souple–ergols–tuyère (Orr 2011 / Barrows & Orr 2021).

Références scientifiques implémentées :
1. J. S. Orr, "A Flight Dynamics Model for a Multi-Actuated Flexible Rocket Vehicle",
   AIAA 2011-6563 (NASA NTRS 20110015712) ; T. M. Barrows & J. S. Orr (2021).
2. M. Ganet-Schoeller, J. Desmariaux & C. Combier, "Structured H-infinity Control
   Design for Launch Vehicles", AerospaceLab Journal Issue 13 (2017) :
   pentes modales IMU / gyromètres et filtrage coupe-bande (notch).
3. NASA SP-8036 (1970) : zéro Tail-Wags-Dog (TWD) en force et en moment.
4. AIAA JSR 2021 (DOI 10.2514/1.A35098) & J. W. Miles (1958) via launchsim.physics.slosh.

Convention de coordonnées planaires (repère corps) :
  - x : axe longitudinal vers le nez [m], origine au CG instantané.
  - z : axe latéral [m].
  - theta : angle de tangage [rad] (rotation +x vers +z).
  - beta  : braquage tuyère [rad] tel que la poussée latérale au pivot x_G = -l_G
            vaut +T * beta et le moment de poussée autour du CG vaut -T * l_G * beta.
            L'inertie tuyère produit alors F_e->p = T*beta + m_e*l_e*beta_ddot
            et M_e->CG = -T*l_G*beta - (I_e + m_e*l_e*l_G)*beta_ddot,
            annulant exactement le moment à omega_TWD,M = sqrt(T*l_G / (I_e + m_e*l_e*l_G)).
"""
from __future__ import annotations

import math
from dataclasses import dataclass

import numpy as np
from scipy import linalg, optimize
from scipy.integrate import solve_ivp

from launchsim.contracts import TVCGainsContract
from launchsim.physics.ema_tvc import EMAActuator5thOrder, EMAParams
from launchsim.physics.slosh import compute_cylindrical_slosh_mode


@dataclass(frozen=True)
class FlexibleVehicleParams:
    """Paramètres d'un micro-lanceur élancé (L ~ 19 m, m ~ 18 t) en vol atmosphérique."""

    # Corps rigide (structure sèche + masse fixe ergols)
    m_fixed: float = 15_200.0      # Masse rigide hors masse ballottante [kg]
    i_fixed: float = 3.10e5        # Inertie tangage autour du CG [kg*m^2]

    # Propulsion et géométrie cardan (cohérent avec EMAParams)
    thrust_n: float = 220_000.0    # Poussée axiale nominale [N]
    l_gimbal: float = 7.0          # Distance CG -> pivot cardan (x_G = -l_gimbal) [m]
    m_engine: float = 180.0        # Masse mobile tuyère [kg]
    l_engine: float = 0.55         # Distance pivot -> CG tuyère [m]
    i_engine_pivot: float = 96.45  # Inertie tuyère autour du pivot I_e = J_e + m_e*l_e^2 [kg*m^2]

    # Réservoir principal (ballottement mode 1 via AIAA JSR 2021 + Miles)
    tank_radius_m: float = 0.80
    tank_fill_height_m: float = 2.40
    tank_liquid_mass_kg: float = 6_000.0
    tank_bottom_x_m: float = -1.50 # Position du fond de réservoir par rapport au CG [m]
    baffle_width_m: float = 0.08
    baffle_depth_m: float = 0.08
    slosh_wave_amp_m: float = 0.06

    # Deux premiers modes propres de flexion libre-libre (normalisés en masse)
    mu_modes: tuple[float, float] = (1.0, 1.0)
    freq_modes_hz: tuple[float, float] = (3.6, 10.2)
    zeta_modes: tuple[float, float] = (0.008, 0.012)

    # Déformées modales Phi(x) [1/sqrt(kg)] et pentes modales Psi(x) = dPhi/dx [1/(m*sqrt(kg))]
    phi_gimbal: tuple[float, float] = (0.012, -0.014)
    psi_gimbal: tuple[float, float] = (-0.0022, 0.0045)
    phi_slosh: tuple[float, float] = (-0.005, 0.006)
    psi_imu: tuple[float, float] = (0.0020, 0.0010)    # Pente modale défavorable à l'IMU (instable sans notch)

    # Aérodynamique linéarisée autour de l'incidence courante (Max-Q)
    q_dyn_pa: float = 28_000.0     # Pression dynamique [Pa]
    s_ref_m2: float = 2.01         # Section maîtresse [m^2]
    c_na_per_rad: float = 3.2      # Pente portance normale dC_N/dalpha [1/rad]
    x_cp_m: float = 3.0            # CP en avant du CG (instable statiquement) [m]
    v_air_m_s: float = 260.0       # Vitesse air de référence [m/s]

    @property
    def omega_twd_force(self) -> float:
        """Pulsation du zéro Tail-Wags-Dog en force latérale [rad/s]."""
        return math.sqrt(self.thrust_n / (self.m_engine * self.l_engine))

    @property
    def omega_twd_moment(self) -> float:
        """Pulsation du zéro Tail-Wags-Dog en moment de tangage [rad/s]."""
        return math.sqrt(
            (self.thrust_n * self.l_gimbal)
            / (self.i_engine_pivot + self.m_engine * self.l_engine * self.l_gimbal)
        )


class BiquadNotchFilter:
    """Filtre coupe-bande continu d'ordre 2 sous forme d'état (contrôlable canonique).

    H(s) = (s^2 + 2*z_n*w0*s + w0^2) / (s^2 + 2*z_d*w0*s + w0^2)
         = 1 + [2*(z_n - z_d)*w0*s] / (s^2 + 2*z_d*w0*s + w0^2)
    """

    def __init__(self, f0_hz: float, zeta_num: float, zeta_den: float) -> None:
        self.w0 = 2.0 * math.pi * f0_hz
        self.zeta_num = zeta_num
        self.zeta_den = zeta_den

    def rhs_and_output(self, z_state: np.ndarray, u: float) -> tuple[np.ndarray, float]:
        """Retourne (dz/dt, y_out) pour l'état interne z_state = [z1, z2]."""
        z1, z2 = float(z_state[0]), float(z_state[1])
        dz1 = z2
        dz2 = -self.w0 * self.w0 * z1 - 2.0 * self.zeta_den * self.w0 * z2 + u
        y_out = u + 2.0 * (self.zeta_num - self.zeta_den) * self.w0 * z2
        return np.array([dz1, dz2], dtype=float), y_out


class CoupledFlexibleRocket:
    """Système mécanique couplé à 5 DDL généralisés q = [z, theta, rho_s, eta_1, eta_2]."""

    def __init__(
        self,
        params: FlexibleVehicleParams | None = None,
        aero_enabled: bool = True,
        damping_enabled: bool = True,
        slosh_enabled: bool = True,
    ) -> None:
        self.p = params or FlexibleVehicleParams()
        self.aero_enabled = aero_enabled
        self.damping_enabled = damping_enabled
        self.slosh_enabled = slosh_enabled

        # Paramètres du mode 1 de ballottement (AIAA JSR 2021 + Miles)
        a_ax = max(self.p.thrust_n / max(self.p.m_fixed + self.p.tank_liquid_mass_kg, 1.0), 9.81)
        self.slosh = compute_cylindrical_slosh_mode(
            radius_m=self.p.tank_radius_m,
            fill_height_m=self.p.tank_fill_height_m,
            liquid_mass_kg=self.p.tank_liquid_mass_kg,
            a_axial_m_s2=a_ax,
            mode=1,
            baffle_width_m=self.p.baffle_width_m,
            baffle_depth_m=self.p.baffle_depth_m,
            wave_amp_m=self.p.slosh_wave_amp_m,
        )
        self.x_slosh = self.p.tank_bottom_x_m + self.slosh.height_from_bottom_aiaa2021_m

    def mass_matrix(self) -> np.ndarray:
        """Matrice de masse généralisée M (5x5), symétrique définie positive par construction."""
        p = self.p
        m_s = self.slosh.mass_kg if self.slosh_enabled else 1e-6
        M_base = np.diag([p.m_fixed, p.i_fixed, 0.0, p.mu_modes[0], p.mu_modes[1]])
        b_s = np.array([1.0, self.x_slosh, 1.0, p.phi_slosh[0], p.phi_slosh[1]], dtype=float)
        return M_base + m_s * np.outer(b_s, b_s)

    def stiffness_matrix(self) -> np.ndarray:
        """Matrice de raideur généralisée K (5x5)."""
        p = self.p
        m_s = self.slosh.mass_kg if self.slosh_enabled else 1e-6
        w1 = 2.0 * math.pi * p.freq_modes_hz[0]
        w2 = 2.0 * math.pi * p.freq_modes_hz[1]
        return np.diag(
            [
                0.0,
                0.0,
                m_s * (self.slosh.omega_rad_s**2),
                p.mu_modes[0] * (w1**2),
                p.mu_modes[1] * (w2**2),
            ]
        )

    def damping_matrix(self) -> np.ndarray:
        """Matrice d'amortissement généralisé D (5x5)."""
        if not self.damping_enabled:
            return np.zeros((5, 5), dtype=float)
        p = self.p
        m_s = self.slosh.mass_kg if self.slosh_enabled else 1e-6
        w1 = 2.0 * math.pi * p.freq_modes_hz[0]
        w2 = 2.0 * math.pi * p.freq_modes_hz[1]
        return np.diag(
            [
                0.0,
                0.0,
                2.0 * self.slosh.zeta_miles * m_s * self.slosh.omega_rad_s,
                2.0 * p.zeta_modes[0] * p.mu_modes[0] * w1,
                2.0 * p.zeta_modes[1] * p.mu_modes[1] * w2,
            ]
        )

    def mechanical_energy(self, q: np.ndarray, q_dot: np.ndarray) -> float:
        """Énergie mécanique totale E = 0.5*q_dot^T M q_dot + 0.5*q^T K q [J]."""
        M = self.mass_matrix()
        K = self.stiffness_matrix()
        return 0.5 * float(q_dot @ M @ q_dot) + 0.5 * float(q @ K @ q)

    def imu_measurement(self, q: np.ndarray, q_dot: np.ndarray) -> tuple[float, float]:
        """Mesures d'attitude et de vitesse angulaire IMU contaminées par les pentes modales.

        Ganet-Schoeller et al. (AerospaceLab 2017) :
          theta_IMU = theta + sum_k Psi_k(x_IMU) * eta_k
          q_GY      = theta_dot + sum_k Psi_k(x_IMU) * eta_k_dot
        """
        psi = self.p.psi_imu
        theta_imu = float(q[1] + psi[0] * q[3] + psi[1] * q[4])
        q_gy = float(q_dot[1] + psi[0] * q_dot[3] + psi[1] * q_dot[4])
        return theta_imu, q_gy

    def tvc_and_twd_forces(
        self,
        beta: float,
        beta_ddot: float,
        q: np.ndarray,
        side_load_n: float = 0.0,
    ) -> np.ndarray:
        """Efforts généralisés de poussée TVC, couplage Tail-Wags-Dog et side-loads."""
        p = self.p
        # Rotation locale de la poussée due à la pente structurale au cardan (follower force)
        slope_gimbal = p.psi_gimbal[0] * q[3] + p.psi_gimbal[1] * q[4]
        f_lat_gimbal = p.thrust_n * (beta + slope_gimbal) + p.m_engine * p.l_engine * beta_ddot + side_load_n
        tau_pivot_react = -p.i_engine_pivot * beta_ddot

        q_z = f_lat_gimbal
        q_theta = -p.l_gimbal * f_lat_gimbal + tau_pivot_react
        q_eta1 = p.phi_gimbal[0] * f_lat_gimbal + p.psi_gimbal[0] * tau_pivot_react
        q_eta2 = p.phi_gimbal[1] * f_lat_gimbal + p.psi_gimbal[1] * tau_pivot_react
        return np.array([q_z, q_theta, 0.0, q_eta1, q_eta2], dtype=float)

    def aero_forces(self, q: np.ndarray, q_dot: np.ndarray, wind_lat_m_s: float = 0.0) -> np.ndarray:
        """Efforts aérodynamiques normaux et moment statiquement instable (CP devant CG)."""
        if not self.aero_enabled:
            return np.zeros(5, dtype=float)
        p = self.p
        # Incidence aérodynamique alpha = theta - (v_z - w_lat) / V_air
        alpha = float(q[1] - (q_dot[0] - wind_lat_m_s) / max(p.v_air_m_s, 1.0))
        f_n = p.q_dyn_pa * p.s_ref_m2 * p.c_na_per_rad * alpha
        m_a = p.x_cp_m * f_n
        return np.array([f_n, m_a, 0.0, 0.0, 0.0], dtype=float)

    def accelerations(
        self,
        q: np.ndarray,
        q_dot: np.ndarray,
        beta: float,
        beta_ddot: float,
        wind_lat_m_s: float = 0.0,
        side_load_n: float = 0.0,
    ) -> np.ndarray:
        """Résout M * q_ddot = Q_TVC_TWD + Q_aero - D * q_dot - K * q."""
        M = self.mass_matrix()
        K = self.stiffness_matrix()
        D = self.damping_matrix()
        Q_ext = self.tvc_and_twd_forces(beta, beta_ddot, q, side_load_n) + self.aero_forces(q, q_dot, wind_lat_m_s)
        rhs_vec = Q_ext - D @ q_dot - K @ q
        return np.linalg.solve(M, rhs_vec)


def simulate_closed_loop_gust(
    vehicle: CoupledFlexibleRocket,
    gains: TVCGainsContract,
    ema_params: EMAParams | None = None,
    use_notch: bool = True,
    wind_gust_m_s: float = 15.0,
    t_span: tuple[float, float] = (0.0, 6.0),
    dt_out: float = 0.005,
) -> dict[str, np.ndarray]:
    """Simule en boucle fermée : Lanceur souple (5 DDL) + EMA ordre 5 + Notch + PD.

    Vecteur d'état complet (17 états) :
      [0:5]   q     = [z, theta, rho_s, eta_1, eta_2]
      [5:10]  q_dot = [z_dot, theta_dot, rho_s_dot, eta_1_dot, eta_2_dot]
      [10:15] x_ema = [beta, beta_dot, theta_m, theta_m_dot, i_q]
      [15:17] z_nf  = état interne du filtre coupe-bande (notch)
    """
    ema = EMAActuator5thOrder(ema_params)
    notch = BiquadNotchFilter(
        f0_hz=gains.notch_f0_hz,
        zeta_num=gains.notch_zeta_num,
        zeta_den=gains.notch_zeta_den,
    )

    def _gust(t: float) -> float:
        # Rafale 1-cosinus MIL-F-8785C sur t in [0.5, 2.0] s
        if 0.5 <= t <= 2.0:
            return 0.5 * wind_gust_m_s * (1.0 - math.cos(2.0 * math.pi * (t - 0.5) / 1.5))
        return 0.0

    def rhs(t: float, y: np.ndarray) -> np.ndarray:
        q = y[0:5]
        q_dot = y[5:10]
        x_ema = y[10:15]
        z_nf = y[15:17]

        # 1. Mesure IMU contaminée par les pentes modales
        theta_imu, q_gy = vehicle.imu_measurement(q, q_dot)

        # 2. Loi PD + filtrage coupe-bande (signe : beta > 0 produit moment négatif -> stabilise theta > 0)
        u_pd = gains.kp * theta_imu + gains.kd * q_gy
        dz_nf, u_filt = notch.rhs_and_output(z_nf, u_pd)
        beta_cmd = u_filt if use_notch else u_pd

        # 3. Actionneur EMA d'ordre 5 (fournit beta et beta_ddot pour le couplage TWD)
        dx_ema = ema.rhs(x_ema, beta_cmd_rad=beta_cmd)
        beta = float(x_ema[0])
        beta_ddot = float(dx_ema[1])

        # 4. Accélérations couplées du lanceur souple
        q_ddot = vehicle.accelerations(q, q_dot, beta=beta, beta_ddot=beta_ddot, wind_lat_m_s=_gust(t))
        return np.concatenate([q_dot, q_ddot, dx_ema, dz_nf])

    y0 = np.zeros(17, dtype=float)
    t_eval = np.arange(t_span[0], t_span[1] + 0.5 * dt_out, dt_out)
    sol = solve_ivp(rhs, t_span=t_span, y0=y0, method="Radau", t_eval=t_eval, rtol=1e-6, atol=1e-8)
    if not sol.success:
        raise RuntimeError(f"Échec boucle fermée Radau : {sol.message}")

    return {
        "t": sol.t,
        "z": sol.y[0],
        "theta_deg": np.degrees(sol.y[1]),
        "rho_s": sol.y[2],
        "eta_1": sol.y[3],
        "eta_2": sol.y[4],
        "beta_deg": np.degrees(sol.y[10]),
        "i_q": sol.y[14],
        "nfev": np.array([sol.nfev]),
    }
def linearize_plant_15(
    vehicle: CoupledFlexibleRocket,
    ema: EMAActuator5thOrder,
    eps: float = 1e-6,
) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    """Linéarise par différences centrées le système plante 15 états [q(5), q_dot(5), x_ema(5)].

    Entrée : beta_cmd_rad (scalaire).
    Sorties : [theta_imu, q_gy] (2 composantes).
    """

    def rhs(x15: np.ndarray, u: float) -> np.ndarray:
        q, qd, xe = x15[0:5], x15[5:10], x15[10:15]
        dxe = ema.rhs(xe, beta_cmd_rad=u)
        qdd = vehicle.accelerations(q, qd, beta=float(xe[0]), beta_ddot=float(dxe[1]))
        return np.concatenate([qd, qdd, dxe])

    def out(x15: np.ndarray) -> np.ndarray:
        th, qg = vehicle.imu_measurement(x15[0:5], x15[5:10])
        return np.array([th, qg], dtype=float)

    x0 = np.zeros(15, dtype=float)
    a_p = np.zeros((15, 15), dtype=float)
    b_p = np.zeros((15, 1), dtype=float)
    c_p = np.zeros((2, 15), dtype=float)
    for j in range(15):
        dx = np.zeros(15, dtype=float)
        dx[j] = eps
        a_p[:, j] = (rhs(x0 + dx, 0.0) - rhs(x0 - dx, 0.0)) / (2.0 * eps)
        c_p[:, j] = (out(x0 + dx) - out(x0 - dx)) / (2.0 * eps)
    b_p[:, 0] = (rhs(x0, eps) - rhs(x0, -eps)) / (2.0 * eps)
    return a_p, b_p, c_p


def assemble_open_loop_17(
    a_p: np.ndarray,
    b_p: np.ndarray,
    c_p: np.ndarray,
    kp: float,
    kd: float,
    f0_hz: float,
    zeta_num: float,
    zeta_den: float,
) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    """Assemble le système boucle ouverte 17 états (plante 15 + filtre notch 2) sur beta_cmd.

    Convention rétroaction négative (1 + L(s) = 0, matrice boucle fermée A_cl = A - k*B*C).
    """
    w0 = 2.0 * math.pi * f0_hz
    c_pd = kp * c_p[0:1, :] + kd * c_p[1:2, :]
    a_mat = np.zeros((17, 17), dtype=float)
    a_mat[0:15, 0:15] = a_p
    a_mat[15, 16] = 1.0
    a_mat[16, 0:15] = c_pd[0, :]
    a_mat[16, 15] = -(w0 * w0)
    a_mat[16, 16] = -2.0 * zeta_den * w0

    b_mat = np.zeros((17, 1), dtype=float)
    b_mat[0:15, 0] = b_p[:, 0]

    c_mat = np.zeros((1, 17), dtype=float)
    c_mat[0, 0:15] = -c_pd[0, :]
    c_mat[0, 16] = -2.0 * (zeta_num - zeta_den) * w0
    return a_mat, b_mat, c_mat


def precompute_plant_modal_frf(
    vehicle: CoupledFlexibleRocket,
    ema: EMAActuator5thOrder,
) -> dict[str, np.ndarray]:
    """Pré-calcule la linéarisation 15 états et la décomposition modale pour FRF rapide exacte."""
    a_p, b_p, c_p = linearize_plant_15(vehicle, ema)
    # L'état 0 (translation latérale libre z) a une colonne nulle : réduction exacte à 14 états
    a14 = a_p[1:, 1:]
    b14 = b_p[1:, :]
    c14 = c_p[:, 1:]
    lam, vec = linalg.eig(a14)
    vinv_b = linalg.solve(vec, b14)[:, 0]
    cv = c14 @ vec
    r_th = cv[0, :] * vinv_b
    r_q = cv[1, :] * vinv_b

    w1 = 2.0 * math.pi * vehicle.p.freq_modes_hz[0]
    w2 = 2.0 * math.pi * vehicle.p.freq_modes_hz[1]
    w_grid = np.unique(
        np.concatenate(
            [
                np.geomspace(0.05, 10.0, 120),
                np.linspace(w1 * 0.85, w1 * 1.15, 220),
                np.linspace(w2 * 0.92, w2 * 1.08, 80),
                np.geomspace(10.0, 300.0, 120),
            ]
        )
    )
    denom = 1j * w_grid[:, None] - lam[None, :]
    g_th = np.sum(r_th[None, :] / denom, axis=1)
    g_q = np.sum(r_q[None, :] / denom, axis=1)
    return {
        "a_p": a_p,
        "b_p": b_p,
        "c_p": c_p,
        "lam": lam,
        "r_th": r_th,
        "r_q": r_q,
        "w_grid": w_grid,
        "g_th": g_th,
        "g_q": g_q,
    }


def evaluate_exact_margins_17(
    plant_data: dict[str, np.ndarray],
    kp: float,
    kd: float,
    f0_hz: float,
    zeta_num: float,
    zeta_den: float,
) -> dict[str, float]:
    """Calcule exactement pôles boucle fermée, LFGM, HFGM (A - k*B*C + brentq), PM et DM (|L|=1 + brentq).

    Conventions de phase (croisements multiples |L(jw)| = 1) :
      - cw_deg = (angle(L) + 180°) mod 360° dans [0, 360°) : rotation horaire (retard) jusqu'à -1 ;
      - PM     = min(cw_deg, 360° - cw_deg) dans [0, 180°] : distance angulaire à -1 ;
      - DM     = radians(cw_deg) / w_g * 1000 [ms].
    """
    a_mat, b_mat, c_mat = assemble_open_loop_17(
        plant_data["a_p"], plant_data["b_p"], plant_data["c_p"], kp, kd, f0_hz, zeta_num, zeta_den
    )
    # Matrice réduite 16 états (hors translation rigide z à valeur propre 0)
    a16 = a_mat[1:, 1:]
    bc16 = b_mat[1:, :] @ c_mat[:, 1:]
    eigs_cl = linalg.eigvals(a16 - bc16)
    max_re = max(float(ev.real) for ev in eigs_cl)
    osc_eigs = [float(ev.real) for ev in eigs_cl if abs(ev.imag) > 2.0]
    osc_re = max(osc_eigs) if osc_eigs else max_re

    if max_re >= 0.0:
        return {
            "max_closed_loop_re_s_inv": max_re,
            "max_oscillatory_re_s_inv": osc_re,
            "lfgm_dB": 0.0,
            "hfgm_dB": 0.0,
            "phase_margin_deg": 0.0,
            "delay_margin_ms": 0.0,
        }

    # 1. Marges de gain exactes par balayage du gain de boucle k dans A - k*B*C + raffinement brentq
    def f_k(k: float) -> float:
        return max(float(ev.real) for ev in linalg.eigvals(a16 - k * bc16))

    lfgm_db = float("inf")
    k_lo_pts = [1.0, 0.75, 0.55, 0.40, 0.28, 0.18, 0.10, 0.05, 0.02, 0.005]
    for k_hi, k_lo in zip(k_lo_pts[:-1], k_lo_pts[1:]):
        if f_k(k_lo) >= 0.0:
            k_crit = float(optimize.brentq(f_k, k_lo, k_hi, xtol=1e-6, rtol=1e-6))
            lfgm_db = -20.0 * math.log10(k_crit)
            break

    hfgm_db = float("inf")
    k_hi_pts = [1.0, 1.25, 1.55, 1.95, 2.50, 3.30, 4.50, 6.50, 10.0, 20.0]
    for k_lo, k_hi in zip(k_hi_pts[:-1], k_hi_pts[1:]):
        if f_k(k_hi) >= 0.0:
            k_crit = float(optimize.brentq(f_k, k_lo, k_hi, xtol=1e-6, rtol=1e-6))
            hfgm_db = 20.0 * math.log10(k_crit)
            break

    # 2. Marges de phase et de retard exactes sur tous les croisements |L(jw)| = 1 affinés par brentq
    lam = plant_data["lam"]
    r_th = plant_data["r_th"]
    r_q = plant_data["r_q"]
    w_grid = plant_data["w_grid"]
    w0 = 2.0 * math.pi * f0_hz

    def eval_l(w: float) -> complex:
        s_val = 1j * w
        denom = s_val - lam
        g_th_w = np.sum(r_th / denom)
        g_q_w = np.sum(r_q / denom)
        h_nf = (s_val * s_val + 2.0 * zeta_num * w0 * s_val + w0 * w0) / (
            s_val * s_val + 2.0 * zeta_den * w0 * s_val + w0 * w0
        )
        return complex(-(kp * g_th_w + kd * g_q_w) * h_nf)

    s_vec = 1j * w_grid
    h_vec = (s_vec * s_vec + 2.0 * zeta_num * w0 * s_vec + w0 * w0) / (
        s_vec * s_vec + 2.0 * zeta_den * w0 * s_vec + w0 * w0
    )
    l_vec = -(kp * plant_data["g_th"] + kd * plant_data["g_q"]) * h_vec
    mags = np.abs(l_vec)

    pms: list[float] = []
    dms: list[float] = []
    g_idxs = np.where((mags[:-1] - 1.0) * (mags[1:] - 1.0) <= 0.0)[0]
    for i in g_idxs:
        w_g = float(optimize.brentq(lambda w: abs(eval_l(w)) - 1.0, float(w_grid[i]), float(w_grid[i + 1]), xtol=1e-9))
        l_g = eval_l(w_g)
        ang_deg = math.degrees(math.atan2(l_g.imag, l_g.real))
        cw_deg = (ang_deg + 180.0) % 360.0
        pm_deg = min(cw_deg, 360.0 - cw_deg)
        dm_ms = (math.radians(cw_deg) / w_g) * 1000.0
        pms.append(pm_deg)
        dms.append(dm_ms)

    return {
        "max_closed_loop_re_s_inv": max_re,
        "max_oscillatory_re_s_inv": osc_re,
        "lfgm_dB": lfgm_db,
        "hfgm_dB": hfgm_db,
        "phase_margin_deg": min(pms) if pms else 0.0,
        "delay_margin_ms": min(dms) if dms else 0.0,
    }
