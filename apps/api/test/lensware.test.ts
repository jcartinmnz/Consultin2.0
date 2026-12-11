import { describe, expect, it, vi } from "vitest";
import { LensWareOrderSource, type OrdenApi } from "../src/sources/orders/lensware";
import { etapaLensWare } from "../src/sources/orders/estados";
import { ejecutarTool, type ToolContext } from "../src/agent/tools";
import { MockPriceSource } from "../src/sources/prices/mock";

/** Fila como la devuelve el API Bridge real: trae receta y datos del paciente. */
const fila = (over: Partial<OrdenApi> & Record<string, unknown> = {}) => ({
  ordnumb: "99024793", ordnumbh: "2612009987", custnumb: "387", reference: "2961799",
  status: "PRNT", rec_stat: "", entry_date: "2026-12-11", plan_delv: "2026-12-15",
  prod_status_code: "BISS", prod_status_group: "Biselado", prod_status_label: "Bisel: Salida",
  sph_r: "-0.75", sph_l: "-0.75", cyl_r: "-0.50", cyl_l: "-0.25", axis_r: "15", axis_l: "115",
  add_r: "2.25", add_l: "2.25", pd_r: "30.0", pd_l: "28.0", height_r: "25.0", height_l: "25.0",
  cons_lastname: "PEREZ", cons_city: "HEREDIA", internal_remark: "nota interna", entry_user: "ABRIL",
  lensname_r: "INTELLIGENCE VARI CR39 HC", cust_name: "Audivision",
  ...over,
});

function fuente(items: unknown[]) {
  const fetchImpl = vi.fn(async (_url: URL | RequestInfo, _init?: RequestInit) =>
    new Response(JSON.stringify({ items, total: items.length }), { headers: { "content-type": "application/json" } }));
  return { src: new LensWareOrderSource("https://api.example.test", "tlx_test", fetchImpl as unknown as typeof fetch), fetchImpl };
}

describe("LensWare API: datos que salen", () => {
  it("solo copia campos de producción: nada de receta ni paciente (Ley 8968)", async () => {
    const { src } = fuente([fila()]);
    const o = await src.obtener("2612009987", "387");
    expect(o).not.toBeNull();
    const texto = JSON.stringify(o);
    for (const prohibido of ["-0.75", "2.25", "PEREZ", "HEREDIA", "nota interna", "ABRIL", "INTELLIGENCE", "sph", "axis", "cons_"]) {
      expect(texto).not.toContain(prohibido);
    }
    expect(o).toMatchObject({ numeroOrden: "2612009987", codigoCliente: "387", estado: "En producción", estacion: "Biselado y montaje", referencia: "2961799" });
  });

  it("envía la llave en X-API-Key y filtra por cliente en la consulta", async () => {
    const { src, fetchImpl } = fuente([fila()]);
    await src.obtener("2612009987", "387");
    const [url, init] = fetchImpl.mock.calls[0]!;
    const u = new URL(String(url));
    expect(u.pathname).toBe("/api/v1/orders");
    expect(u.searchParams.get("custnumb")).toBe("387");
    expect(u.searchParams.get("search")).toBe("2612009987");
    expect((init!.headers as Record<string, string>)["X-API-Key"]).toBe("tlx_test");
    expect((init!.headers as Record<string, string>)["user-agent"]).toBeTruthy(); // el WAF de Topex lo exige
  });
});

describe("LensWare API: seguridad entre ópticas", () => {
  it("si el API devolviera una orden de otro cliente, no se entrega", async () => {
    const { src } = fuente([fila({ custnumb: "1002" })]);
    expect(await src.obtener("2612009987", "387")).toBeNull();
  });

  it("sin código de cliente no consulta", async () => {
    const { src, fetchImpl } = fuente([fila()]);
    expect(await src.obtener("2612009987")).toBeNull();
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("descarta coincidencias por bandeja: solo número de orden exacto", async () => {
    const { src } = fuente([fila({ ordnumbh: "2612000001", ordnumb: "99000001" })]); // el API la encontró por bandeja
    expect(await src.obtener("8359", "387")).toBeNull();
  });

  it("recientes filtra filas de otros clientes", async () => {
    const { src } = fuente([fila(), fila({ custnumb: "1002", ordnumbh: "2612009989" })]);
    const r = await src.recientes("387");
    expect(r.map((o) => o.numeroOrden)).toEqual(["2612009987"]);
  });

  it("estado_orden con la fuente real: otra óptica no ve la orden", async () => {
    const { src } = fuente([fila({ custnumb: "1002" })]);
    const ctx: ToolContext = {
      prices: new MockPriceSource(), orders: src, escalar: vi.fn(async () => {}), ahora: new Date("2026-12-11T10:00:00-06:00"),
      optica: { id: "o1", nombre: "Audivisión", codigoLensware: "387" },
    };
    const r = await ejecutarTool("estado_orden", { numero_orden: "2612009987" }, ctx);
    expect((r.data as any).encontrada).toBe(false);
  });
});

describe("estados reales de LensWare", () => {
  it("traduce estados de orden y estaciones", () => {
    expect(etapaLensWare("INIT", "", "").label).toBe("Recibida, en preparación");
    expect(etapaLensWare("PRNT", "ARLV", "Antireflejo")).toMatchObject({ label: "En producción", estacion: "Antirreflejo" });
    expect(etapaLensWare("DEFA", "DEFA", "Despacho")).toMatchObject({ label: "Lista, en despacho", final: true });
    expect(etapaLensWare("SHIP", "", "")).toMatchObject({ label: "Entregada", final: true });
  });

  it("detenida esperando aro o en reproceso → alerta para escalar", () => {
    expect(etapaLensWare("PRNT", "SAC1", "")).toMatchObject({ label: "En espera del aro", alerta: true });
    expect(etapaLensWare("PRNT", "OFCL", "")).toMatchObject({ alerta: true });
    expect(etapaLensWare("PRNT", "CIRE", "")).toMatchObject({ label: "En reproceso", alerta: true });
    expect(etapaLensWare("XXXX", "", "")).toMatchObject({ alerta: true });
  });

  it("un error de cálculo (RecStat ERR) no se le muestra a la óptica ni escala", async () => {
    const { src } = fuente([fila({ status: "SERV", rec_stat: "ERR", prod_status_code: "SERV", prod_status_group: "" })]);
    const o = await src.obtener("2612009987", "387");
    expect(o).toMatchObject({ estado: "En producción", alerta: false });
  });

  it("fecha de entrega vence al final del día en Costa Rica", async () => {
    const { src } = fuente([fila({ plan_delv: "2026-12-15" })]);
    const ctx: ToolContext = {
      prices: new MockPriceSource(), orders: src, escalar: vi.fn(async () => {}),
      optica: { id: "o1", nombre: "Audivisión", codigoLensware: "387" },
      ahora: new Date("2026-12-15T17:00:00-06:00"),
    };
    const r = await ejecutarTool("estado_orden", { numero_orden: "2612009987" }, ctx);
    expect((r.data as any).orden.atrasada).toBe(false);
    const r2 = await ejecutarTool("estado_orden", { numero_orden: "2612009987" }, { ...ctx, ahora: new Date("2026-12-16T09:00:00-06:00") });
    expect((r2.data as any).orden).toMatchObject({ atrasada: true, requiere_escalamiento: true });
  });
});
