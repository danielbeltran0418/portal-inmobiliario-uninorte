// Carga los índices del RAG (Fase 3).
// Uso: npm run ia:indexar   (lee .env.local; necesita ollama y, para las
//      propiedades, los workers corriendo)
//
//   1. Base de conocimiento: fragmenta docs/conocimiento/*.md, calcula sus
//      embeddings y los guarda en conocimiento_fragmentos (aquí mismo).
//   2. Propiedades: publica una tarea propiedad.indexar por cada propiedad
//      publicada; el worker calcula lo que haga falta (no repite si el texto
//      no cambió).
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { crearClienteAdmin } from '../src/lib/supabase/cliente-admin'
import { fragmentarMarkdown } from '../src/lib/rag/fragmentar'
import { indexarConocimiento } from '../src/lib/rag/indexar'
import { cerrarPublicador, publicarTarea } from '../src/lib/colas/publicador'

const CARPETA = join(process.cwd(), 'docs', 'conocimiento')

async function conocimiento(): Promise<void> {
  const archivos = readdirSync(CARPETA).filter((a) => a.endsWith('.md')).sort()
  const admin = crearClienteAdmin()
  for (const archivo of archivos) {
    const fragmentos = fragmentarMarkdown(archivo, readFileSync(join(CARPETA, archivo), 'utf8'))
    const total = await indexarConocimiento(archivo, fragmentos)
    console.log(`conocimiento: ${archivo} -> ${total} fragmentos`)
  }
  // Fuentes cuyo archivo ya no existe.
  const { error } = await admin.from('conocimiento_fragmentos').delete().not('fuente', 'in', `(${archivos.map((a) => `"${a}"`).join(',')})`)
  if (error) throw new Error('No se pudieron borrar fuentes retiradas')
}

async function propiedades(): Promise<void> {
  const { data, error } = await crearClienteAdmin().from('propiedades').select('id').eq('estado', 'publicada')
  if (error) throw new Error('No se pudieron listar las propiedades publicadas')
  for (const { id } of data ?? []) await publicarTarea('propiedad.indexar', { propiedadId: id })
  console.log(`propiedades: ${data?.length ?? 0} tareas propiedad.indexar encoladas`)
}

async function principal(): Promise<void> {
  try {
    await conocimiento()
    await propiedades()
  } finally {
    await cerrarPublicador()
  }
}

principal().catch((error) => {
  console.error('FALLA:', error instanceof Error ? error.message : error)
  process.exit(1)
})
