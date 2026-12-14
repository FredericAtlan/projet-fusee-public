"""Actionneur TVC électromécanique (EMA) d'ordre 5 (Farì et al., DLR/ESA, EUCASS 2023).

Référence :
- S. Farì, D. Seelbinder, S. Theil (DLR), P. Simplício, S. Bennani (ESA),
  "Sensor fault detection and isolation for Electro-Mechanical Actuator",
  EUCASS 2023, DOI 10.13009/EUCASS2023-504.

Vecteur d'état x = [beta, beta_dot, theta_m, theta_m_dot, i_q] :
  - beta        : angle de braquage tuyère [rad]
  - beta_dot    : vitesse angulaire tuyère [rad/s]
  - theta_m     : angle rotor moteur PMSM [rad]
  - theta_m_dot : vitesse angulaire rotor [rad/s]
  - i_q         : courant stator en quadrature [A]
"""
from __future__ import annotations

import math
from dataclasses import dataclass

import numpy as np


@dataclass(frozen=True)
class EMAParams:
    """Paramètres d'un actionneur EMA de classe micro-lanceur (tuyère ~180 kg)."""

    # Tuyère et suspension cardan
    j_e: float = 42.0          # Inertie tuyère autour de son propre CG [kg*m^2]
    m_e: float = 180.0         # Masse mobile tuyère [kg]
    l_e: float = 0.55          # Distance pivot -> CG tuyère [m]
    k_e: float = 1_200.0       # Raideur souple soufflets / flexibles [N*m/rad]
    b_e: float = 180.0         # Amortissement visqueux cardan [N*m*s/rad]

    # Transmission vis à billes + compliance structurale
    l_a: float = 0.42          # Bras de levier cardan -> rotule vérin [m]
    l_g: float = 0.0025        # Pas réduit vis à billes y_a / theta_m [m/rad]
    k_s: float = 1.8e7         # Raideur équivalente en série (support + vis + tige) [N/m]
    eta_e: float = 0.88        # Rendement mécanique vis à billes [-]

    # Moteur PMSM et électronique de puissance
    j_a: float = 1.8e-3        # Inertie rotor + vis [kg*m^2]
    b_a: float = 2.2e-3        # Amortissement visqueux rotor [N*m*s/rad]
    tau_coulomb: float = 0.35  # Frottement sec Coulomb (régularisé tanh) [N*m]
    k_t: float = 0.85          # Constante de couple moteur [N*m/A]
    k_bemf: float = 0.85       # Constante force contre-électromotrice [V*s/rad]
    r_m: float = 0.45          # Résistance stator [Ohm]
    l_m: float = 2.8e-3        # Inductance stator [H]

    # Limites physiques et boucle de commande interne cascadée
    beta_max_rad: float = math.radians(8.0)
    v_max: float = 270.0       # Bus DC [V]
    i_max: float = 95.0        # Limite courant onduleur [A]
    kp_pos: float = 42.0       # Gain boucle position -> vitesse rotor cible [(rad/s)/rad]
    kp_vel: float = 0.45       # Gain boucle vitesse -> courant cible [A/(rad/s)]
    kp_cur: float = 6.5        # Gain boucle courant -> tension v_q [V/A]

    @property
    def i_nozzle_pivot(self) -> float:
        """Inertie totale de la tuyère autour du pivot de cardan I_E = J_e + m_e * l_e^2."""
        return self.j_e + self.m_e * (self.l_e**2)

    @property
    def alpha(self) -> float:
        return 1.0 / self.i_nozzle_pivot

    @property
    def compliance_freq_hz(self) -> float:
        """Fréquence propre de compliance transmission-tuyère (k_s * L_a^2 / I_E)."""
        return math.sqrt((self.k_e + (self.l_a**2) * self.k_s) * self.alpha) / (2.0 * math.pi)


class EMAActuator5thOrder:
    """Modèle d'état d'ordre 5 d'un actionneur TVC électromécanique."""

    def __init__(self, params: EMAParams | None = None) -> None:
        self.p = params or EMAParams()

    def control_voltage(self, x: np.ndarray, beta_cmd_rad: float) -> float:
        """Boucle cascadée interne position -> vitesse rotor -> courant -> tension v_q."""
        p = self.p
        _, _, theta_m, theta_m_dot, i_q = x
        beta_ref = float(np.clip(beta_cmd_rad, -p.beta_max_rad, p.beta_max_rad))
        theta_m_ref = (p.l_a / p.l_g) * beta_ref
        w_m_ref = p.kp_pos * (theta_m_ref - theta_m)
        i_ref = float(np.clip(p.kp_vel * (w_m_ref - theta_m_dot), -p.i_max, p.i_max))
        # Feedforward FEM + proportionnel courant
        v_q = p.kp_cur * (i_ref - i_q) + p.r_m * i_q + p.k_bemf * theta_m_dot
        return float(np.clip(v_q, -p.v_max, p.v_max))

    def rhs(
        self,
        x: np.ndarray,
        beta_cmd_rad: float,
        tau_ext_nozzle: float = 0.0,
        d_motor_torque: float = 0.0,
    ) -> np.ndarray:
        """Équations d'état d'ordre 5 (Farì et al., EUCASS 2023).

        tau_ext_nozzle : couple externe sur la tuyère (ex. side-loads ou Dog-Wags-Tail) [N*m].
        d_motor_torque : perturbation couple sur l'arbre moteur [N*m].
        """
        p = self.p
        x1, x2, x3, x4, x5 = x
        v_q = self.control_voltage(x, beta_cmd_rad)

        # Force élastique de la transmission F_e = k_s * (L_g * theta_m - L_a * beta)
        f_elastic = p.k_s * (p.l_g * x3 - p.l_a * x1)

        # 1-2. Dynamique tuyère autour du cardan
        dx1 = x2
        dx2 = p.alpha * (p.l_a * f_elastic - p.k_e * x1 - p.b_e * x2 + tau_ext_nozzle)

        # 3-4. Dynamique rotor moteur + vis à billes (avec frottement sec lissé)
        tau_fric = p.tau_coulomb * math.tanh(x4 / 1.5)
        dx3 = x4
        dx4 = (
            -(p.l_g / p.eta_e) * f_elastic - p.b_a * x4 - tau_fric + p.k_t * x5 + d_motor_torque
        ) / p.j_a

        # 5. Dynamique électrique stator (axe q)
        dx5 = (-p.r_m * x5 - p.k_bemf * x4 + v_q) / p.l_m

        return np.array([dx1, dx2, dx3, dx4, dx5], dtype=float)
