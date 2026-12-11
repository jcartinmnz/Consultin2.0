export interface Env {
  // vars
  PRICES_SOURCE: "mock" | "neon";
  ORDERS_SOURCE: "mock" | "lensware";
  CHANNEL: "dev" | "zernio";
  /** Simulador del panel (/dev/*). "off" lo apaga. Independiente de CHANNEL. */
  SIMULADOR?: "on" | "off";
  /** URL del panel, a donde vuelve el usuario tras conectar una cuenta en Zernio. */
  PANEL_URL?: string;
  ANTHROPIC_MODEL: string;
  LAB_NAME: string;
  /** API Bridge de LensWare (Topex). Solo acepta tráfico desde América: ver [placement] en wrangler.toml */
  LENSWARE_API_URL?: string;

  // secrets
  DATABASE_URL: string;
  ANTHROPIC_API_KEY: string;
  ZERNIO_API_KEY?: string;
  ZERNIO_WEBHOOK_SECRET?: string;
  ADMIN_API_KEY: string;
  /** Protege /tools/* si Forja (u otro orquestador) llama las herramientas por HTTP */
  TOOLS_API_KEY?: string;
  /** API key de LensWare (X-API-Key). Solo lectura de órdenes. */
  LENSWARE_API_KEY?: string;
}

export type AppBindings = { Bindings: Env };
