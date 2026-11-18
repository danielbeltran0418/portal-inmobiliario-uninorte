import 'server-only'
import type { SupabaseClient } from '@supabase/supabase-js'
import { aLiteralVector, calcularEmbedding } from '@/lib/ia/embeddings'

/**
 * Búsqueda semántica del catálogo: el texto libre del buscador ("apartamento
 * iluminado cerca de la universidad") se convierte en un embedding y se compara
 * con el índice de propiedades publicadas (buscar_propiedades_semanticas).
 *
 * Devuelve id -> similitud, o null si Ollama o la base fallan: en ese caso el
 * catálogo vuelve a la búsqueda por palabras (ILIKE), como antes.
 */
export const SIMILITUD_MIN_CATALOGO = 0.4
export const MAXIMO_RESULTADOS_SEMANTICOS = 200

export async function rankingSemantico(
  cliente: SupabaseClient,
  texto: string | undefined,
): Promise<Map<string, number> | null> {
  if (!texto) return null
  try {
    const { data, error } = await cliente.rpc('buscar_propiedades_semanticas', {
      p_embedding: aLiteralVector(await calcularEmbedding(texto)),
      p_limite: MAXIMO_RESULTADOS_SEMANTICOS,
      p_similitud_min: SIMILITUD_MIN_CATALOGO,
    })
    if (error) return null
    return new Map(((data ?? []) as { propiedad_id: string; similitud: number }[]).map((f) => [f.propiedad_id, f.similitud]))
  } catch {
    return null
  }
}
