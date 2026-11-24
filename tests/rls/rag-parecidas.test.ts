import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { randomUUID } from 'node:crypto'
import { clienteAdmin, clienteAnonimo, crearUsuarioDePrueba } from './ayudantes'
import { consultar } from './ayudantes-citas'

// 20261124000100_rag_propiedades_parecidas: alternativas parecidas a una
// PROPIEDAD (su embedding guardado), no a la pregunta del comprador. El vector
// nunca sale de la base: la función devuelve solo ids de PUBLICADAS.

const admin = clienteAdmin()
const DIMENSION = 1024
let idVendedor = ''
let barrioId = ''
let origen = ''
let gemela = ''
let borrador = ''

/** Vector unitario en una coordenada al azar: casi ortogonal a los embeddings reales. */
function vectorEn(indice: number): string {
  const v = new Array<number>(DIMENSION).fill(0)
  v[indice] = 1
  return `[${v.join(',')}]`
}
const VECTOR = vectorEn(Math.floor(Math.random() * DIMENSION))

async function propiedad(estado: 'borrador' | 'publicada'): Promise<string> {
  const { data, error } = await admin.from('propiedades').insert({
    vendedor_id: idVendedor, barrio_id: barrioId, slug: `rag-par-${randomUUID().slice(0, 8)}`,
    titulo: 'Propiedad de prueba RAG parecidas', descripcion: 'Descripcion suficiente para la prueba.',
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

async function parecidas(propiedadId: string): Promise<{ data: Record<string, unknown>[]; error: unknown }> {
  const { data, error } = await clienteAnonimo().rpc('buscar_propiedades_parecidas', {
    p_propiedad_id: propiedadId, p_limite: 200, p_similitud_min: 0.99,
  })
  return { data: (data ?? []) as Record<string, unknown>[], error }
}

beforeAll(async () => {
  idVendedor = await crearUsuarioDePrueba({ correo: `rag-par-${randomUUID()}@prueba.test`, password: 'ClaveDePrueba123!', rol: 'vendedor' })
  const { data } = await admin.from('barrios').select('id').eq('slug', 'riomar').single()
  barrioId = data!.id
  origen = await propiedad('publicada')
  gemela = await propiedad('publicada')
  borrador = await propiedad('borrador')
  for (const id of [origen, gemela, borrador]) {
    const { error } = await admin.from('propiedades_embeddings').insert({
      propiedad_id: id, modelo: 'prueba', huella: 'c'.repeat(64), embedding: VECTOR,
    })
    if (error) throw error
  }
})

afterAll(async () => {
  await admin.from('propiedades').delete().in('id', [origen, gemela, borrador])
})

describe('buscar_propiedades_parecidas', () => {
  it('devuelve la otra publicada con el mismo vector, nunca el borrador ni la propia, y solo id y similitud', async () => {
    const { data, error } = await parecidas(origen)
    expect(error).toBeNull()
    const ids = data.map((f) => f.propiedad_id)
    expect(ids).toContain(gemela)
    expect(ids).not.toContain(borrador)
    expect(ids).not.toContain(origen)
    const fila = data.find((f) => f.propiedad_id === gemela)!
    expect(Object.keys(fila).sort()).toEqual(['propiedad_id', 'similitud'])
    expect(fila.similitud).toBeCloseTo(1, 5)
  })

  it('con un borrador como origen no devuelve nada: su vector oculto no sirve de sonda (positivo: la publicada sí)', async () => {
    const desdeBorrador = await parecidas(borrador)
    expect(desdeBorrador.error).toBeNull()
    expect(desdeBorrador.data).toEqual([])

    const desdePublicada = await parecidas(gemela)
    expect(desdePublicada.data.map((f) => f.propiedad_id)).toContain(origen)
  })

  it('al despublicar el origen deja de servir aunque su vector siga guardado', async () => {
    const { error } = await admin.from('propiedades').update({ estado: 'pausada' }).eq('id', origen)
    expect(error).toBeNull()
    try {
      expect((await parecidas(origen)).data).toEqual([])
      // Y desde la gemela, el origen pausado tampoco sale como alternativa.
      expect((await parecidas(gemela)).data.map((f) => f.propiedad_id)).not.toContain(origen)
    } finally {
      await admin.from('propiedades').update({ estado: 'publicada' }).eq('id', origen)
    }
  })

  it('no hereda EXECUTE de PUBLIC; anon sí lo tiene (caso positivo)', async () => {
    const filas = await consultar<{ publico: boolean; anon: boolean }>(
      `SELECT EXISTS (SELECT 1 FROM aclexplode(p.proacl) a WHERE a.grantee = 0 AND a.privilege_type = 'EXECUTE') AS publico,
              has_function_privilege('anon', p.oid, 'EXECUTE') AS anon
         FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = 'public' AND p.proname = 'buscar_propiedades_parecidas'`,
    )
    expect(filas).toEqual([{ publico: false, anon: true }])
  })
})
