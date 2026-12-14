/** Contrat entre le récit de la vitrine mobile (main.ts) et les scènes autonomes (actionneur, physique). */
export interface SceneCtx {
  /** Ouvre la feuille « Passer en mode ordinateur » (avertissement léger puis lien vers le site complet). */
  onDesktop(): void;
}

export interface SceneHandle {
  /** Appelé quand la scène devient visible (true) ou quitte l'écran (false) : démarrer/arrêter animations et minuteries. */
  setActive(active: boolean): void;
  destroy(): void;
}

/** Une scène se monte dans un conteneur plein écran fourni par le récit, avec la forme `(host, ctx) => SceneHandle`. */
export type MountScene = (host: HTMLElement, ctx: SceneCtx) => SceneHandle;
