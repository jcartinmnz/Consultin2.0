/**
 * Vincula las ópticas con su código de cliente de LensWare (`opticas.codigo_lensware`).
 *
 *   DATABASE_URL=... LENSWARE_API_URL=https://api-cr.topex-labs.net LENSWARE_API_KEY=... \
 *     pnpm --filter api exec tsx scripts/vincular-lensware.ts [--aplicar] [--incluir 528,584]
 *
 * En LensWare el código de cliente (`custnumb`) es el código SAP de la óptica. Pero el código
 * da acceso a las órdenes: un código equivocado deja a una óptica ver órdenes de otra. Por eso
 * solo se vincula automáticamente si el nombre en LensWare se parece al de la óptica; el resto
 * se lista para revisarlo con Topex y se agrega con --incluir (códigos SAP confirmados).
 * Sin --aplicar solo muestra lo que haría. No toca ópticas que ya tienen código.
 */
import { eq, isNull } from "drizzle-orm";
import { getDb } from "../src/db/client";
import { opticas } from "../src/db/schema";

const UMBRAL = 0.2;
const VACIAS = new Set(["OPTICA", "OPTICAS", "S", "A", "DE", "LA", "EL", "Y", "C1", "SA", "SRL"]);

export function palabras(s: string): Set<string> {
  const t = s.normalize("NFD").replace(/[̀-ͯ]/g, "").toUpperCase();
  return new Set((t.match(/[A-Z0-9]+/g) ?? []).filter((w) => !VACIAS.has(w)));
}

/** Parecido entre nombres (Jaccard de palabras, sin "óptica", "S.A.", etc.). */
export function parecido(a: string, b: string): number {
  const A = palabras(a), B = palabras(b);
  const inter = [...A].filter((w) => B.has(w)).length;
  return inter / Math.max(1, new Set([...A, ...B]).size);
}

async function clientesLensWare(url: string, key: string): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  for (let page = 1; ; page++) {
    const u = new URL("/api/v1/customers", url);
    u.searchParams.set("page_size", "500");
    u.searchParams.set("page", String(page));
    const res = await fetch(u, { headers: { "X-API-Key": key, "user-agent": "consultin/2.0 (Expertia)" } });
    if (!res.ok) throw new Error(`LensWare /customers ${res.status}`);
    const body = (await res.json()) as { items: { custnumb: string; name1: string }[]; pages: number };
    for (const c of body.items) out.set(String(c.custnumb).trim(), c.name1.trim());
    if (page >= body.pages) return out;
  }
}

async function main() {
  const { DATABASE_URL, LENSWARE_API_URL, LENSWARE_API_KEY } = process.env;
  if (!DATABASE_URL || !LENSWARE_API_URL || !LENSWARE_API_KEY) throw new Error("Faltan DATABASE_URL, LENSWARE_API_URL o LENSWARE_API_KEY");
  const aplicar = process.argv.includes("--aplicar");
  const i = process.argv.indexOf("--incluir");
  const incluir = new Set(i > 0 ? (process.argv[i + 1] ?? "").split(",").map((s) => s.trim()).filter(Boolean) : []);

  const lw = await clientesLensWare(LENSWARE_API_URL, LENSWARE_API_KEY);
  const db = getDb(DATABASE_URL);
  const pendientes = await db.select().from(opticas).where(isNull(opticas.codigoLensware));
  const usados = new Set((await db.select({ c: opticas.codigoLensware }).from(opticas)).map((r) => r.c).filter(Boolean));

  const vincular: { id: string; codigo: string; nombre: string; lw: string }[] = [];
  const revisar: string[] = [];
  for (const o of pendientes) {
    const sap = (o.codigoSap ?? "").trim();
    const nombreLw = lw.get(sap);
    if (!sap || !nombreLw) { revisar.push(`  ${sap || "(sin SAP)"} · ${o.nombre} → no existe en LensWare`); continue; }
    const p = Math.max(parecido(o.nombre, nombreLw), parecido(`${o.nombre} ${o.razonSocial ?? ""}`, nombreLw));
    if (p < UMBRAL && !incluir.has(sap)) { revisar.push(`  ${sap} · ${o.nombre} → LensWare: "${nombreLw}"`); continue; }
    if (usados.has(sap)) { revisar.push(`  ${sap} · ${o.nombre} → código ya asignado a otra óptica (¿sucursales con un solo cliente en LensWare?)`); continue; }
    usados.add(sap);
    vincular.push({ id: o.id, codigo: sap, nombre: o.nombre, lw: nombreLw });
  }

  console.log(`LensWare: ${lw.size} clientes · ópticas sin código: ${pendientes.length}`);
  console.log(`Se vinculan: ${vincular.length}`);
  console.log(`Para revisar con Topex (${revisar.length}):\n${revisar.join("\n")}`);
  if (!aplicar) { console.log("\n(Simulación: agregar --aplicar para guardar)"); return; }
  for (const v of vincular) await db.update(opticas).set({ codigoLensware: v.codigo }).where(eq(opticas.id, v.id));
  console.log(`Guardado: ${vincular.length} ópticas vinculadas.`);
}

if (process.argv[1]?.endsWith("vincular-lensware.ts")) await main();
