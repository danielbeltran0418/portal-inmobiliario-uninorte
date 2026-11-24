import 'server-only'
import type { SupabaseClient } from '@supabase/supabase-js'
import { aLiteralVector, calcularEmbedding } from '@/lib/ia/embeddings'

/**
 * Recuperación (la R de RAG) para el asistente de cada propiedad:
 *   - fragmentos de la base de conocimiento del portal (políticas, proceso),
 *     parecidos al MENSAJE del comprador, y
 *   - hasta 3 propiedades publicadas parecidas a la PROPIEDAD, como
 *     alternativas. Se buscan por la propiedad y no por la pregunta: "¿hay algo
 *     más barato?" no se parece a ninguna ficha, y sin lista el modelo las
 *     inventaba.
 *
 * Las dos búsquedas son independientes: si Ollama falla, las alternativas
 * igual llegan (no necesitan embeber nada). NUNCA lanza: en el peor caso el
 * asistente responde solo con la ficha.
 */

export interface FragmentoRecuperado {
  titulo: string
  contenido: string
  similitud: number
}

export interface AlternativaRecuperada {
  titulo: string
  tipo_inmueble: string
  operacion: string
  precio: number
  habitaciones: number | null
  barrio: string | null
  ruta: string
  similitud: number
}

export interface ContextoRAG {
  conocimiento: FragmentoRecuperado[]
  alternativas: AlternativaRecuperada[]
}

export const CONTEXTO_VACIO: ContextoRAG = { conocimiento: [], alternativas: [] }

/** Umbrales de similitud coseno (bge-m3): por debajo, el resultado es ruido. */
export const SIMILITUD_MIN_CONOCIMIENTO = 0.45
export const SIMILITUD_MIN_ALTERNATIVAS = 0.5
const MAXIMO_CONOCIMIENTO = 3
const MAXIMO_ALTERNATIVAS = 3
const MAXIMO_CARACTERES_CONSULTA = 1_000
/**
 * Candidatos a pedir antes de filtrar por operación (que se aplica después):
 * con pocos, si los más parecidos son de la otra operación no quedaría ninguno.
 */
const CANDIDATOS_ALTERNATIVAS = 50

interface FilaAlternativa {
  id: string
  slug: string
  titulo: string
  tipo_inmueble: string
  operacion: string
  precio: number
  habitaciones: number | null
  barrio: { slug: string; nombre: string } | null
}

export async function recuperarContexto(
  cliente: SupabaseClient,
  opciones: { consulta: string; propiedadId: string; operacion: string },
): Promise<ContextoRAG> {
  const consulta = opciones.consulta.trim().slice(0, MAXIMO_CARACTERES_CONSULTA)
  if (!consulta) return CONTEXTO_VACIO
  const [conocimiento, alternativas] = await Promise.all([
    recuperarConocimiento(cliente, consulta),
    recuperarAlternativas(cliente, opciones.propiedadId, opciones.operacion),
  ])
  return { conocimiento, alternativas }
}

async function recuperarConocimiento(cliente: SupabaseClient, consulta: string): Promise<FragmentoRecuperado[]> {
  try {
    const vector = aLiteralVector(await calcularEmbedding(consulta))
    const { data } = await cliente.rpc('buscar_conocimiento', {
      p_embedding: vector, p_limite: MAXIMO_CONOCIMIENTO, p_similitud_min: SIMILITUD_MIN_CONOCIMIENTO,
    })
    return ((data ?? []) as FragmentoRecuperado[])
      .map(({ titulo, contenido, similitud }) => ({ titulo, contenido, similitud }))
  } catch (error) {
    console.warn('[RAG] Sin conocimiento recuperado:', error instanceof Error ? error.name : 'error')
    return []
  }
}

async function recuperarAlternativas(
  cliente: SupabaseClient,
  propiedadId: string,
  operacion: string,
): Promise<AlternativaRecuperada[]> {
  try {
    const { data: similares } = await cliente.rpc('buscar_propiedades_parecidas', {
      p_propiedad_id: propiedadId, p_limite: CANDIDATOS_ALTERNATIVAS, p_similitud_min: SIMILITUD_MIN_ALTERNATIVAS,
    })
    const rangos = new Map(((similares ?? []) as { propiedad_id: string; similitud: number }[])
      .map((f) => [f.propiedad_id, f.similitud]))
    if (rangos.size === 0) return []
    // Columnas públicas de la ficha, y solo publicadas y de la misma operación.
    const { data } = await cliente.from('propiedades')
      .select('id, slug, titulo, tipo_inmueble, operacion, precio, habitaciones, barrio:barrios(slug, nombre)')
      .in('id', [...rangos.keys()])
      .eq('estado', 'publicada')
      .eq('operacion', operacion)
    return ((data ?? []) as unknown as FilaAlternativa[])
      .filter((p) => p.barrio)
      .map((p) => ({
        titulo: p.titulo, tipo_inmueble: p.tipo_inmueble, operacion: p.operacion, precio: p.precio,
        habitaciones: p.habitaciones, barrio: p.barrio!.nombre, ruta: `/${p.barrio!.slug}/${p.slug}`,
        similitud: rangos.get(p.id) ?? 0,
      }))
      .sort((a, b) => b.similitud - a.similitud)
      .slice(0, MAXIMO_ALTERNATIVAS)
  } catch (error) {
    console.warn('[RAG] Sin alternativas recuperadas:', error instanceof Error ? error.name : 'error')
    return []
  }
}
