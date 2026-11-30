import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { randomUUID } from 'node:crypto'
import type { SupabaseClient } from '@supabase/supabase-js'
import { clienteAdmin, clienteAnonimo, crearUsuarioDePrueba, sesionVendedor } from './ayudantes'
import { consultar } from './ayudantes-citas'

// 20261118000300_rag_pgvector: los índices vectoriales no se leen ni se
// escriben directamente; la búsqueda pública pasa por dos funciones SECURITY
// DEFINER que devuelven solo ids de PUBLICADAS (o texto de conocimiento) y
// nunca el vector.

const admin = clienteAdmin()
const DIMENSION = 1024
let vendedor: SupabaseClient
let idVendedor = ''
let barrioId = ''
let publicada = ''
let borrador = ''
const FUENTE = `prueba-${randomUUID()}.md`

/** Vector unitario en una coordenada: casi ortogonal a los embeddings reales (densos). */
function vectorEn(indice: number): string {
  const v = new Array<number>(DIMENSION).fill(0)
  v[indice] = 1
  return `[${v.join(',')}]`
}
const VECTOR = vectorEn(Math.floor(Math.random() * DIMENSION))

async function propiedad(estado: 'borrador' | 'publicada'): Promise<string> {
  const { data, error } = await admin.from('propiedades').insert({
    vendedor_id: idVendedor, barrio_id: barrioId, slug: `rag-${randomUUID().slice(0, 8)}`,
    titulo: 'Propiedad de prueba RAG', descripcion: 'Descripcion suficiente para la prueba.',
    operacion: 'venta', tipo_inmueble: 'casa', precio: 100000000, estado: 'borrador',
  }).select('id').single()
  if (error) throw error
  if (estado === 'publicada') {
    await admin.from('imagenes_propiedad').insert({
      propiedad_id: data!.id, ruta_storage: `fixtures/${randomUUID()}.webp`, alt_text: 'Imagen prestada para publicar',
    })
    const { error: e } = await admin.from('propiedades').update({ estado }).eq('id', data!.id)
    if (e) throw e
  }
  return data!.id as string
}

beforeAll(async () => {
  const correo = `rag-vendedor-${randomUUID()}@prueba.test`
  idVendedor = await crearUsuarioDePrueba({ correo, password: 'ClaveDePrueba123!', rol: 'vendedor' })
  vendedor = await sesionVendedor()
  const { data } = await admin.from('barrios').select('id').eq('slug', 'riomar').single()
  barrioId = data!.id
  publicada = await propiedad('publicada')
  borrador = await propiedad('borrador')
  for (const id of [publicada, borrador]) {
    const { error } = await admin.from('propiedades_embeddings').insert({
      propiedad_id: id, modelo: 'prueba', huella: 'a'.repeat(64), embedding: VECTOR,
    })
    if (error) throw error
  }
  const { error } = await admin.from('conocimiento_fragmentos').insert({
    fuente: FUENTE, orden: 0, titulo: 'Fragmento de prueba', contenido: 'Contenido de prueba', modelo: 'prueba', embedding: VECTOR,
  })
  if (error) throw error
})

afterAll(async () => {
  await admin.from('conocimiento_fragmentos').delete().eq('fuente', FUENTE)
  await admin.from('propiedades').delete().in('id', [publicada, borrador])
})

describe('tablas de embeddings: solo service_role', () => {
  it.each(['propiedades_embeddings', 'conocimiento_fragmentos'])(
    '%s: un vendedor y un anónimo no leen ni escriben (42501); service_role sí lee (caso positivo)',
    async (tabla) => {
      const { data, error } = await admin.from(tabla).select('modelo').eq('modelo', 'prueba').limit(1)
      expect(error).toBeNull()
      expect(data).toHaveLength(1)

      for (const [quien, cliente] of [['vendedor', vendedor], ['anon', clienteAnonimo()]] as const) {
        const lectura = await cliente.from(tabla).select('modelo').limit(1)
        expect(lectura.error?.code, `${quien} select`).toBe('42501')
        const borrado = await cliente.from(tabla).delete().eq('modelo', 'prueba')
        expect(borrado.error?.code, `${quien} delete`).toBe('42501')
      }
      // El dueño de la propiedad tampoco escribe su propio embedding.
      const insercion = await vendedor.from('propiedades_embeddings').insert({
        propiedad_id: publicada, modelo: 'x', huella: 'b'.repeat(64), embedding: VECTOR,
      })
      expect(insercion.error?.code).toBe('42501')
    },
  )
})

describe('buscar_propiedades_semanticas', () => {
  it('un anónimo recibe la publicada y NUNCA el borrador, aunque los dos tengan el mismo vector', async () => {
    const { data, error } = await clienteAnonimo().rpc('buscar_propiedades_semanticas', {
      p_embedding: VECTOR, p_limite: 200, p_similitud_min: 0.99,
    })
    expect(error).toBeNull()
    const ids = (data as { propiedad_id: string }[]).map((f) => f.propiedad_id)
    expect(ids).toContain(publicada)
    expect(ids).not.toContain(borrador)
  })

  it('devuelve solo id y similitud (nunca el vector) y respeta p_excluir', async () => {
    const { data } = await clienteAnonimo().rpc('buscar_propiedades_semanticas', {
      p_embedding: VECTOR, p_limite: 200, p_similitud_min: 0.99,
    })
    const fila = (data as Record<string, unknown>[]).find((f) => f.propiedad_id === publicada)!
    expect(Object.keys(fila).sort()).toEqual(['propiedad_id', 'similitud'])
    expect(fila.similitud).toBeCloseTo(1, 5)

    const { data: sin } = await clienteAnonimo().rpc('buscar_propiedades_semanticas', {
      p_embedding: VECTOR, p_limite: 200, p_similitud_min: 0.99, p_excluir: publicada,
    })
    expect((sin as { propiedad_id: string }[]).map((f) => f.propiedad_id)).not.toContain(publicada)
  })

  it('al despublicar, la propiedad deja de salir aunque su vector siga guardado', async () => {
    const { error } = await admin.from('propiedades').update({ estado: 'pausada' }).eq('id', publicada)
    expect(error).toBeNull()
    try {
      const { data } = await clienteAnonimo().rpc('buscar_propiedades_semanticas', {
        p_embedding: VECTOR, p_limite: 200, p_similitud_min: 0.99,
      })
      expect((data as { propiedad_id: string }[]).map((f) => f.propiedad_id)).not.toContain(publicada)
    } finally {
      await admin.from('propiedades').update({ estado: 'publicada' }).eq('id', publicada)
    }
  })
})

describe('buscar_conocimiento', () => {
  it('un anónimo recibe título y contenido, sin el vector', async () => {
    const { data, error } = await clienteAnonimo().rpc('buscar_conocimiento', {
      p_embedding: VECTOR, p_limite: 10, p_similitud_min: 0.99,
    })
    expect(error).toBeNull()
    const fila = (data as Record<string, unknown>[]).find((f) => f.fuente === FUENTE)!
    expect(fila).toMatchObject({ titulo: 'Fragmento de prueba', contenido: 'Contenido de prueba' })
    expect(Object.keys(fila).sort()).toEqual(['contenido', 'fuente', 'similitud', 'titulo'])
  })
})

describe('las funciones no heredan EXECUTE de PUBLIC', () => {
  it('ni buscar_propiedades_semanticas ni buscar_conocimiento tienen entrada para PUBLIC; anon sí (caso positivo)', async () => {
    const filas = await consultar<{ nombre: string; publico: boolean; anon: boolean }>(
      `SELECT p.proname AS nombre,
              EXISTS (SELECT 1 FROM aclexplode(p.proacl) a WHERE a.grantee = 0 AND a.privilege_type = 'EXECUTE') AS publico,
              has_function_privilege('anon', p.oid, 'EXECUTE') AS anon
         FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = 'public' AND p.proname IN ('buscar_propiedades_semanticas', 'buscar_conocimiento')
        ORDER BY 1`,
    )
    expect(filas).toEqual([
      { nombre: 'buscar_conocimiento', publico: false, anon: true },
      { nombre: 'buscar_propiedades_semanticas', publico: false, anon: true },
    ])
  })
})
