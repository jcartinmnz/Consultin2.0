import { eq } from "drizzle-orm";
import type { Db } from "../../db/client";
import { productos } from "../../db/schema";
import type { BusquedaPrecio, PriceSource } from "../types";
import { ranking, type ProductoRow } from "./scoring";

/**
 * Lee la lista de precios importada en Neon (tabla `productos`).
 * Con ~500–2,000 productos es más simple y exacto traer los candidatos filtrados por tipo
 * y puntuar en memoria. Si crece mucho: agregar pg_trgm o embeddings (pgvector) aquí,
 * sin tocar al agente.
 */
export class NeonPriceSource implements PriceSource {
  readonly nombre = "neon";
  constructor(private db: Db) {}

  async buscar(q: BusquedaPrecio, limite = 8) {
    // Sin filtrar por tipo en SQL: el tipo pesa en la puntuación (ver scoring.ts), porque el modelo a veces lo elige mal
    const rows = await this.db.select().from(productos).where(eq(productos.activo, true));
    const num = (v: string | null) => (v === null ? null : Number(v));
    const candidatos: ProductoRow[] = rows.map((r) => ({
      sku: r.sku, nombre: r.nombre, tipo: r.tipo, material: r.material,
      indice: num(r.indice), tratamiento: r.tratamiento,
      esferaMin: num(r.esferaMin), esferaMax: num(r.esferaMax), cilindroMax: num(r.cilindroMax),
      precio: Number(r.precio), moneda: r.moneda, alias: r.alias,
      familia: r.familia, diseno: r.diseno, nivel: r.nivel, uso: r.uso, color: r.color,
      notas: r.notas, consultar: r.consultar, unidad: r.unidad,
    }));
    return ranking(candidatos, q, limite);
  }
}
