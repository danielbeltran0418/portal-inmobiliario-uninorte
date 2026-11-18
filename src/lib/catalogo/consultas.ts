import type { SupabaseClient } from '@supabase/supabase-js'
import type { FiltrosCatalogo } from './filtros'

export const TAMANO_PAGINA = 12
/** Tope de filas de la búsqueda híbrida, que se pagina en memoria. */
const MAXIMO_RESULTADOS_HIBRIDOS = 300
// La lista explícita evita que una columna nueva se exponga por accidente.
const COLUMNAS_LISTADO = 'id,slug,barrio_id,titulo,operacion,tipo_inmueble,precio,moneda,habitaciones,banos,area_m2,estrato,parqueaderos,actualizado_en,imagenes_propiedad!inner(id,alt_text,orden)'

/**
 * Filtro or() de PostgREST para las palabras clave: titulo o descripcion.
 * `texto` TIENE que venir de leerFiltros (solo letras, numeros y espacios): es
 * lo que impide que una coma, un parentesis o un comodin cambien la consulta.
 */
export function filtroTextoLibre(texto: string): string {
  const patron = `"*${texto}*"`
  return `titulo.ilike.${patron},descripcion.ilike.${patron}`
}

interface ConsultaFiltrable {
  eq(columna: string, valor: string): ConsultaFiltrable
  gte(columna: string, valor: number): ConsultaFiltrable
  lte(columna: string, valor: number): ConsultaFiltrable
  or(filtro: string): ConsultaFiltrable
}

/**
 * Los filtros del catalogo sobre una consulta de `propiedades`. Lo comparten el
 * catalogo y los avisos de busquedas guardadas: un filtro nuevo se anade aqui
 * una sola vez y los dos lo aplican igual. `filtros` TIENE que venir de
 * leerFiltros (valores ya validados).
 */
export function aplicarFiltros<T>(consulta: T, filtros: Omit<FiltrosCatalogo, 'pagina'>): T {
  let q = consulta as unknown as ConsultaFiltrable
  if (filtros.operacion) q = q.eq('operacion', filtros.operacion)
  if (filtros.tipo) q = q.eq('tipo_inmueble', filtros.tipo)
  if (filtros.precioMin !== undefined) q = q.gte('precio', filtros.precioMin)
  if (filtros.precioMax !== undefined) q = q.lte('precio', filtros.precioMax)
  if (filtros.estratoMin !== undefined) q = q.gte('estrato', filtros.estratoMin)
  if (filtros.estratoMax !== undefined) q = q.lte('estrato', filtros.estratoMax)
  if (filtros.habitacionesMin !== undefined) q = q.gte('habitaciones', filtros.habitacionesMin)
  if (filtros.banosMin !== undefined) q = q.gte('banos', filtros.banosMin)
  if (filtros.parqueaderosMin !== undefined) q = q.gte('parqueaderos', filtros.parqueaderosMin)
  if (filtros.administracionMax !== undefined) q = q.lte('administracion', filtros.administracionMax)
  if (filtros.texto) q = q.or(filtroTextoLibre(filtros.texto))
  return q as unknown as T
}

/**
 * Publicadas de un barrio (su id) o de una ciudad (los ids de sus barrios).
 *
 * `ranking` (id -> similitud, de rankingSemantico en semantica.ts) cambia el
 * texto libre de palabras clave a búsqueda semántica: en lugar del ILIKE se
 * filtra por los ids del ranking y se ordena por similitud. Sin ranking (null),
 * el texto se busca por palabras, como antes.
 */
export async function listarPropiedadesPublicas(
  cliente: SupabaseClient,
  barrios: string | readonly string[],
  filtros: FiltrosCatalogo,
  ranking: ReadonlyMap<string, number> | null = null,
) {
  const inicio = (filtros.pagina - 1) * TAMANO_PAGINA
  if (!Number.isSafeInteger(inicio) || inicio < 0 || !Number.isSafeInteger(inicio + TAMANO_PAGINA - 1)) {
    throw new Error('Página fuera de rango')
  }
  if (Array.isArray(barrios) && barrios.length === 0) return { propiedades: [], total: 0 }
  const base = cliente.from('propiedades')
    .select(COLUMNAS_LISTADO, { count: 'exact' })
    .eq('estado', 'publicada')
  let consulta = typeof barrios === 'string' ? base.eq('barrio_id', barrios) : base.in('barrio_id', [...barrios])

  if (ranking && filtros.texto) {
    // Búsqueda híbrida: lo que se parece por significado (ids del ranking)
    // UNIDO a lo que contiene literalmente el texto (el mismo ILIKE de
    // siempre). Así una palabra exacta o un código del título se sigue
    // encontrando aunque la propiedad aún no esté indexada. El ILIKE usa el
    // texto ya saneado por leerFiltros y los ids salen del ranking (uuids).
    const ids = [...ranking.keys()]
    const coincidencia = ids.length > 0
      ? `${filtroTextoLibre(filtros.texto)},id.in.(${ids.join(',')})`
      : filtroTextoLibre(filtros.texto)
    const { data, error } = await aplicarFiltros(consulta, { ...filtros, texto: undefined })
      .or(coincidencia)
      .limit(MAXIMO_RESULTADOS_HIBRIDOS)
    if (error) throw new Error('No se pudo cargar el catálogo')
    // Primero las que traen el texto literal en el título; después, por similitud.
    const texto = filtros.texto.toLocaleLowerCase('es')
    const puntaje = (p: { id: string; titulo: string }) =>
      (p.titulo.toLocaleLowerCase('es').includes(texto) ? 2 : 0) + (ranking.get(p.id) ?? 0)
    const ordenadas = [...(data ?? [])].sort((a, b) => puntaje(b) - puntaje(a))
    return { propiedades: ordenadas.slice(inicio, inicio + TAMANO_PAGINA), total: ordenadas.length }
  }


  consulta = aplicarFiltros(consulta, filtros)
  const { data, error, count } = await consulta
    .order('actualizado_en', { ascending: false }).order('id', { ascending: false })
    .range(inicio, inicio + TAMANO_PAGINA - 1)
  if (error) throw new Error('No se pudo cargar el catálogo')
  return { propiedades: data ?? [], total: count ?? 0 }
}

const LIMITE_RECIENTES = 6

/**
 * Propiedades para la portada: publicadas, con al menos una foto y con su
 * barrio (la tarjeta enlaza a /{barrio}/{slug}). Las destacadas (posicionamiento
 * pagado) van primero; despues, las mas nuevas. Un fallo no tumba la portada:
 * devuelve lista vacia y la seccion simplemente no se pinta.
 */
export async function listarRecientes(cliente: SupabaseClient, limite = LIMITE_RECIENTES) {
  const { data, error } = await cliente.from('propiedades')
    .select(`${COLUMNAS_LISTADO},barrios!inner(slug,nombre)`)
    .eq('estado', 'publicada')
    .order('destacada', { ascending: false })
    .order('actualizado_en', { ascending: false })
    .limit(limite)
  if (error) return []
  return data ?? []
}
