/**
 * Traducción de códigos de estado → lenguaje humano.
 * `final` = la orden ya salió del laboratorio. `alerta` = el agente debe escalar.
 *
 * ESTADOS_LENSWARE son los códigos de la demo (órdenes mock). Las órdenes reales usan
 * `etapaLensWare`, con los estados de order_header.Status y production_status de LensWare.
 */
export interface DefEstado {
  label: string;
  final?: boolean;
  alerta?: boolean;
}

export const ESTADOS_LENSWARE: Record<string, DefEstado> = {
  RECV: { label: "Recibida en el laboratorio" },
  HOLD: { label: "En espera — requiere revisión", alerta: true },
  PICK: { label: "Preparando material" },
  SURF: { label: "En tallado" },
  COAT: { label: "En tratamiento (antirreflejo / filtros)" },
  EDGE: { label: "En biselado y montaje" },
  QC:   { label: "En control de calidad" },
  SHIP: { label: "Lista / despachada", final: true },
  RMK:  { label: "En reproceso", alerta: true },
};

export function traducirEstado(codigo: string): DefEstado {
  return ESTADOS_LENSWARE[codigo.toUpperCase()] ?? { label: `Estado ${codigo}`, alerta: true };
}

/**
 * Una orden está atrasada si su fecha estimada ya pasó y no está en estado final.
 * `final` explícito (órdenes reales) tiene prioridad sobre la tabla de la demo.
 */
export function estaAtrasada(fechaEstimada: string | null, codigo: string, ahora = new Date(), final?: boolean): boolean {
  if (!fechaEstimada) return false;
  return !(final ?? traducirEstado(codigo).final) && new Date(fechaEstimada).getTime() < ahora.getTime();
}

// ─── LensWare real (API Bridge de Topex) ────────────────────────────────────

export interface EtapaLensWare extends DefEstado { estacion: string | null }

/**
 * order_header.Status. Ciclo: SAVE → INIT → CALC → EXPT → PRNT → estaciones de planta → DEFA → SHIP.
 * RecStat (ERR/WARN) NO se muestra: igual que el portal de clientes de Topex, los errores
 * de cálculo son parte de producción y los resuelve la planta.
 */
const STATUS_ORDEN: Record<string, DefEstado> = {
  SAVE: { label: "Recibida, en preparación" },
  EDIT: { label: "Recibida, en preparación" },
  INIT: { label: "Recibida, en preparación" },
  CALC: { label: "Recibida, en preparación" },
  EXPT: { label: "Recibida, en preparación" },
  DEFA: { label: "Lista, en despacho", final: true },
  SHIP: { label: "Entregada", final: true },
  XXXX: { label: "Anulada", final: true, alerta: true },
};

/** Grupo de production_status → estación entendible para la óptica. */
const GRUPOS: Record<string, string> = {
  PROCESO: "Preparación", PRODUCCION: "Tallado", ANTIREFLEJO: "Antirreflejo", TINTADO: "Tintado",
  BISELADO: "Biselado y montaje", ENSAMBLE: "Biselado y montaje", "CONTROL CALIDAD": "Control de calidad",
  DESPACHO: "Despacho", BODEGA: "Bodega",
};

/**
 * Estaciones de planta en las que la orden está detenida esperando algo (aro, respuesta de la
 * óptica, revisión) o en reproceso: el agente informa y pasa el caso a una persona.
 */
const ESTACIONES_ALERTA: Array<[RegExp, string]> = [
  [/^(SAC1|SAC6|ESPG|ESPT)$/, "En espera del aro"],
  [/^OFCL$/, "En espera de respuesta de la óptica"],
  [/^(SAC\d?|OFC\d)$/, "En revisión con el equipo de servicio"],
  [/^(CIRE|CIPE|IFPE|REAR|ARRM|ENDB|FIDB|FIDC|IFMO)$/, "En reproceso"],
];

export function etapaLensWare(status: string, prodCodigo: string, prodGrupo: string): EtapaLensWare {
  const st = status.toUpperCase();
  const fija = STATUS_ORDEN[st];
  if (fija && (fija.final || !prodCodigo)) return { ...fija, estacion: null };
  const cod = prodCodigo.toUpperCase();
  for (const [re, label] of ESTACIONES_ALERTA) if (re.test(cod)) return { label, alerta: true, estacion: null };
  const estacion = GRUPOS[prodGrupo.trim().toUpperCase()] ?? null;
  if (fija) return { ...fija, estacion };
  return { label: "En producción", estacion };
}
