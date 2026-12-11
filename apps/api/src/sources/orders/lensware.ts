import type { EstadoOrden, OrderSource } from "../types";
import { etapaLensWare } from "./estados";

/**
 * Órdenes desde el API Bridge de LensWare de Topex (FastAPI, solo lectura para Consultin).
 *
 * - Autenticación: `X-API-Key` (usuario de integración "consultin", rol de consultas).
 *   La llave es un secret del Worker (`LENSWARE_API_KEY`); nunca va al navegador.
 * - La llave NO está atada a un cliente: ve las órdenes de todas las ópticas. Por eso
 *   aquí cada consulta va filtrada por `custnumb` (y el agente vuelve a comparar el código).
 * - Topex solo acepta conexiones desde América: el Worker usa `placement.hostname`
 *   (wrangler.toml) para correr junto al API y no en el data center más cercano al cliente.
 * - El API devuelve receta (esfera, cilindro, eje, adición, DP, alturas) y apellido/ciudad
 *   del paciente. Nada de eso sale de este archivo (Ley 8968): `aEstado` copia solo
 *   campos de producción.
 *
 * Códigos de cliente: `custnumb` de LensWare = código SAP de la óptica
 * (ver scripts/vincular-lensware.ts).
 */
export interface OrdenApi {
  ordnumb: string;
  ordnumbh: string;
  custnumb: string;
  reference?: string | null;
  status: string;
  rec_stat?: string | null;
  entry_date?: string | null;
  plan_delv?: string | null;
  prod_status_code?: string | null;
  prod_status_group?: string | null;
  prod_status_label?: string | null;
}

interface PaginaApi { items: OrdenApi[]; total: number }

const TIMEOUT_MS = 8000;
/** Un año: el máximo que acepta el API para buscar una orden por número. */
const HORAS_BUSQUEDA = 8760;
/** "Mis órdenes": las que entraron en los últimos 30 días. */
const HORAS_RECIENTES = 720;

const limpio = (v: unknown) => String(v ?? "").trim();

/**
 * Fecha de LensWare (AAAA-MM-DD, hora de Costa Rica) a ISO con offset de Costa Rica, no UTC:
 * así el modelo lee el mismo día que ve la óptica. `finDelDia` para fechas de entrega.
 */
function fechaCR(v: string | null | undefined, finDelDia = false): string | null {
  const d = limpio(v);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) return null;
  return `${d}T${finDelDia ? "23:59:00" : "12:00:00"}-06:00`;
}

/** Única salida de datos del API hacia Consultin: solo campos de producción. */
export function aEstado(o: OrdenApi): EstadoOrden {
  const etapa = etapaLensWare(limpio(o.status), limpio(o.prod_status_code), limpio(o.prod_status_group));
  return {
    numeroOrden: limpio(o.ordnumbh) || limpio(o.ordnumb),
    codigoCliente: limpio(o.custnumb),
    estadoCodigo: limpio(o.status),
    estado: etapa.label,
    estacion: etapa.estacion,
    fechaIngreso: fechaCR(o.entry_date),
    fechaEstimada: fechaCR(o.plan_delv, true),
    referencia: limpio(o.reference) || null,
    final: !!etapa.final,
    alerta: !!etapa.alerta,
  };
}

export class LensWareOrderSource implements OrderSource {
  readonly nombre = "lensware";

  private fetchImpl: typeof fetch;

  constructor(private baseUrl: string, private apiKey: string, fetchImpl?: typeof fetch) {
    // En Workers, `fetch` guardado en una propiedad y llamado como método da "Illegal invocation"
    this.fetchImpl = fetchImpl ?? ((input, init) => fetch(input, init));
  }

  private async pagina(params: Record<string, string | number>): Promise<OrdenApi[]> {
    const url = new URL("/api/v1/orders", this.baseUrl);
    for (const [k, v] of Object.entries(params)) url.searchParams.set(k, String(v));
    const res = await this.fetchImpl(url, {
      // El WAF de Topex rechaza (403) requests sin User-Agent, y fetch en Workers no manda uno
      headers: { "X-API-Key": this.apiKey, accept: "application/json", "user-agent": "consultin/2.0 (Expertia)" },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!res.ok) throw new Error(`LensWare API ${res.status}`);
    const body = (await res.json()) as PaginaApi;
    return Array.isArray(body.items) ? body.items : [];
  }

  /**
   * Busca por número visible (OrdNumbH, 10 dígitos) o interno (OrdNumb, 8), siempre
   * dentro del cliente. El API también encuentra por bandeja: se descarta, solo vale el número exacto.
   */
  async obtener(numeroOrden: string, codigoCliente?: string) {
    const n = numeroOrden.replace(/\D/g, "");
    if (n.length < 4 || !codigoCliente) return null;
    const items = await this.pagina({
      search: n, search_scope: "all", custnumb: codigoCliente, hours_back: HORAS_BUSQUEDA, page_size: 10,
    });
    const o = items.find((i) => limpio(i.ordnumbh) === n || limpio(i.ordnumb) === n);
    // Defensa en profundidad: aunque el API ignore el filtro, nunca devolver la orden de otro cliente
    if (!o || limpio(o.custnumb) !== codigoCliente) return null;
    return aEstado(o);
  }

  async recientes(codigoCliente: string, limite = 5) {
    const items = await this.pagina({
      custnumb: codigoCliente, hours_back: HORAS_RECIENTES, page_size: limite, sort_by: "ordnumb", sort_dir: "desc",
    });
    return items.filter((o) => limpio(o.custnumb) === codigoCliente).map(aEstado);
  }
}
