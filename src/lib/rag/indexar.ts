import 'server-only'
import { createHash } from 'node:crypto'
import { crearClienteAdmin } from '@/lib/supabase/cliente-admin'
import { aLiteralVector, calcularEmbedding, calcularEmbeddings, modeloEmbeddings } from '@/lib/ia/embeddings'
import { textoIndexable, type DatosIndexables, type Fragmento } from './fragmentar'

/**
 * Escritura de los índices vectoriales. Solo la usan el worker
 * (propiedad.indexar) y el script npm run ia:indexar: son operaciones del
 * sistema y las tablas no tienen privilegios para usuarios, por eso el cliente
 * admin. Nunca se llama desde una petición de usuario.
 */

export type ResultadoIndexado = 'indexada' | 'sin_cambios' | 'retirada'

const huella = (modelo: string, texto: string) => createHash('sha256').update(`${modelo}\n${texto}`).digest('hex')

export async function indexarPropiedad(propiedadId: string): Promise<ResultadoIndexado> {
  const admin = crearClienteAdmin()
  const { data: prop, error } = await admin
    .from('propiedades')
    .select('estado, titulo, tipo_inmueble, operacion, descripcion, habitaciones, banos, area_m2, estrato, parqueaderos, barrio:barrios(nombre, ciudad)')
    .eq('id', propiedadId)
    .maybeSingle()
  if (error) throw new Error('No se pudo leer la propiedad a indexar')

  // Borrada o no publicada: fuera del índice. buscar_propiedades_semanticas ya
  // filtra por estado, esto solo evita guardar vectores que nadie verá.
  if (!prop || prop.estado !== 'publicada') {
    const { error: e } = await admin.from('propiedades_embeddings').delete().eq('propiedad_id', propiedadId)
    if (e) throw new Error('No se pudo retirar la propiedad del índice')
    return 'retirada'
  }

  const modelo = modeloEmbeddings()
  const texto = textoIndexable(prop as unknown as DatosIndexables)
  const nuevaHuella = huella(modelo, texto)

  const { data: actual } = await admin
    .from('propiedades_embeddings').select('huella').eq('propiedad_id', propiedadId).maybeSingle()
  if (actual?.huella === nuevaHuella) return 'sin_cambios'

  const vector = await calcularEmbedding(texto)
  const { error: e } = await admin.from('propiedades_embeddings').upsert({
    propiedad_id: propiedadId,
    modelo,
    huella: nuevaHuella,
    embedding: aLiteralVector(vector),
    actualizado_en: new Date().toISOString(),
  })
  if (e) throw new Error('No se pudo guardar el embedding de la propiedad')
  return 'indexada'
}

const LOTE_CONOCIMIENTO = 16

/**
 * Reemplaza los fragmentos de una fuente (un archivo de docs/conocimiento).
 * Borra los que sobran si el documento se acortó.
 */
export async function indexarConocimiento(fuente: string, fragmentos: Fragmento[]): Promise<number> {
  const admin = crearClienteAdmin()
  const modelo = modeloEmbeddings()
  for (let i = 0; i < fragmentos.length; i += LOTE_CONOCIMIENTO) {
    const lote = fragmentos.slice(i, i + LOTE_CONOCIMIENTO)
    const vectores = await calcularEmbeddings(lote.map((f) => `${f.titulo}\n${f.contenido}`))
    const { error } = await admin.from('conocimiento_fragmentos').upsert(
      lote.map((f, j) => ({
        fuente: f.fuente, orden: f.orden, titulo: f.titulo, contenido: f.contenido,
        modelo, embedding: aLiteralVector(vectores[j]!), actualizado_en: new Date().toISOString(),
      })),
      { onConflict: 'fuente,orden' },
    )
    if (error) throw new Error(`No se pudo guardar el conocimiento de ${fuente}`)
  }
  const { error } = await admin.from('conocimiento_fragmentos').delete()
    .eq('fuente', fuente).gte('orden', fragmentos.length)
  if (error) throw new Error(`No se pudieron limpiar fragmentos viejos de ${fuente}`)
  return fragmentos.length
}
