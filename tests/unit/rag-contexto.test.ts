import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import type { SupabaseClient } from '@supabase/supabase-js'

vi.mock('server-only', () => ({}))
vi.mock('@/lib/ia/embeddings', () => ({
  calcularEmbedding: vi.fn(),
  aLiteralVector: (vector: number[]) => `[${vector.join(',')}]`,
}))

import { calcularEmbedding } from '@/lib/ia/embeddings'
import {
  CONTEXTO_VACIO,
  recuperarContexto,
  SIMILITUD_MIN_ALTERNATIVAS,
  SIMILITUD_MIN_CONOCIMIENTO,
} from '@/lib/rag/contexto'

interface OpcionesCliente {
  conocimiento?: unknown[]
  errorConocimiento?: object | null
  similares?: unknown[]
  filas?: unknown[]
}

/** Cliente falso: rpc() devuelve datos y from().select().in().eq().eq() devuelve filas. */
function clienteFalso(opciones: OpcionesCliente = {}) {
  const q = { select: vi.fn(), in: vi.fn(), eq: vi.fn() }
  q.select.mockReturnValue(q)
  q.in.mockReturnValue(q)
  q.eq
    .mockReturnValueOnce(q)
    .mockResolvedValueOnce({ data: opciones.filas ?? [], error: null })

  const rpc = vi.fn((nombre: string) =>
    Promise.resolve(
      nombre === 'buscar_conocimiento'
        ? { data: opciones.conocimiento ?? [], error: opciones.errorConocimiento ?? null }
        : { data: opciones.similares ?? [], error: null },
    ),
  )
  const from = vi.fn().mockReturnValue(q)
  return { db: { rpc, from } as unknown as SupabaseClient, rpc, from, q }
}

const RIOMAR = { slug: 'riomar', nombre: 'Riomar' }

const filasPublicadas = [
  { id: 'a', slug: 'casa-a', titulo: 'Casa A', tipo_inmueble: 'casa', operacion: 'venta', precio: 500000000, habitaciones: 3, barrio: RIOMAR },
  { id: 'b', slug: 'casa-b', titulo: 'Casa B', tipo_inmueble: 'casa', operacion: 'venta', precio: 600000000, habitaciones: 4, barrio: RIOMAR },
  { id: 'c', slug: 'casa-c', titulo: 'Casa C', tipo_inmueble: 'casa', operacion: 'venta', precio: 300000000, habitaciones: 2, barrio: RIOMAR },
  { id: 'd', slug: 'casa-d', titulo: 'Casa D', tipo_inmueble: 'casa', operacion: 'venta', precio: 450000000, habitaciones: null, barrio: RIOMAR },
]

const similaresPublicadas = [
  { propiedad_id: 'a', similitud: 0.6 },
  { propiedad_id: 'b', similitud: 0.9 },
  { propiedad_id: 'c', similitud: 0.55 },
  { propiedad_id: 'd', similitud: 0.8 },
]

const OPCIONES = { consulta: '¿Tiene parqueadero?', propiedadId: 'prop-1', operacion: 'venta' }

describe('recuperarContexto', () => {
  let avisoConsola: ReturnType<typeof vi.spyOn>

  beforeEach(() => {
    vi.mocked(calcularEmbedding).mockReset()
    vi.mocked(calcularEmbedding).mockResolvedValue([0.1, 0.2])
    avisoConsola = vi.spyOn(console, 'warn').mockImplementation(() => {})
  })

  afterEach(() => {
    avisoConsola.mockRestore()
  })

  it('busca las alternativas parecidas a la PROPIEDAD, no a la pregunta, con los umbrales de similitud', async () => {
    // "¿Hay algo más barato?" no se parece a ninguna ficha: buscar alternativas
    // con el embedding de la pregunta no trae nada y el modelo las inventaba.
    const { db, rpc } = clienteFalso({ similares: [], conocimiento: [] })

    await recuperarContexto(db, OPCIONES)

    expect(rpc).toHaveBeenCalledWith('buscar_propiedades_parecidas', {
      p_propiedad_id: 'prop-1',
      p_limite: 50,
      p_similitud_min: SIMILITUD_MIN_ALTERNATIVAS,
    })
    expect(rpc).not.toHaveBeenCalledWith('buscar_propiedades_semanticas', expect.anything())
    expect(rpc).toHaveBeenCalledWith('buscar_conocimiento', {
      p_embedding: '[0.1,0.2]',
      p_limite: 3,
      p_similitud_min: SIMILITUD_MIN_CONOCIMIENTO,
    })
  })

  it('embebe la consulta sin espacios sobrantes y la corta a 1000 caracteres', async () => {
    const { db } = clienteFalso()

    await recuperarContexto(db, { ...OPCIONES, consulta: '   ¿Tiene parqueadero?   ' })
    expect(calcularEmbedding).toHaveBeenLastCalledWith('¿Tiene parqueadero?')

    await recuperarContexto(db, { ...OPCIONES, consulta: 'a'.repeat(1500) })
    expect(vi.mocked(calcularEmbedding).mock.lastCall?.[0]).toHaveLength(1000)
  })

  it('ordena las alternativas por similitud descendente y corta a 3', async () => {
    const { db } = clienteFalso({ similares: similaresPublicadas, filas: filasPublicadas })

    const contexto = await recuperarContexto(db, OPCIONES)

    expect(contexto.alternativas.map((a) => a.titulo)).toEqual(['Casa B', 'Casa D', 'Casa A'])
    expect(contexto.alternativas.map((a) => a.similitud)).toEqual([0.9, 0.8, 0.6])
  })

  it('consulta propiedades publicadas de la misma operación y la propiedad actual queda fuera', async () => {
    const { db, from, q } = clienteFalso({ similares: similaresPublicadas, filas: filasPublicadas })

    await recuperarContexto(db, OPCIONES)

    expect(from).toHaveBeenCalledWith('propiedades')
    expect(q.in).toHaveBeenCalledWith('id', ['a', 'b', 'c', 'd'])
    expect(q.eq).toHaveBeenCalledWith('estado', 'publicada')
    expect(q.eq).toHaveBeenCalledWith('operacion', 'venta')
  })

  it('descarta las filas sin barrio aunque tengan la mayor similitud', async () => {
    const sinBarrio = { id: 'e', slug: 'casa-e', titulo: 'Casa E', tipo_inmueble: 'casa', operacion: 'venta', precio: 1, habitaciones: 1, barrio: null }
    const { db } = clienteFalso({
      similares: [
        { propiedad_id: 'a', similitud: 0.7 },
        { propiedad_id: 'e', similitud: 0.99 },
      ],
      filas: [filasPublicadas[0], sinBarrio],
    })

    const contexto = await recuperarContexto(db, OPCIONES)

    expect(contexto.alternativas.map((a) => a.titulo)).toEqual(['Casa A'])
  })

  it('arma la ruta /slug-barrio/slug y copia los campos de la ficha', async () => {
    const { db } = clienteFalso({ similares: [{ propiedad_id: 'a', similitud: 0.7 }], filas: [filasPublicadas[0]] })

    const contexto = await recuperarContexto(db, OPCIONES)

    expect(contexto.alternativas).toEqual([
      {
        titulo: 'Casa A',
        tipo_inmueble: 'casa',
        operacion: 'venta',
        precio: 500000000,
        habitaciones: 3,
        barrio: 'Riomar',
        ruta: '/riomar/casa-a',
        similitud: 0.7,
      },
    ])
  })

  it('devuelve los fragmentos de conocimiento solo con titulo, contenido y similitud', async () => {
    const { db } = clienteFalso({
      conocimiento: [{ titulo: 'Reserva', contenido: 'Se paga en notaría.', similitud: 0.7, id: 'interno' }],
    })

    const contexto = await recuperarContexto(db, OPCIONES)

    expect(contexto.conocimiento).toEqual([{ titulo: 'Reserva', contenido: 'Se paga en notaría.', similitud: 0.7 }])
  })

  it('si la búsqueda de conocimiento falla, igual devuelve las alternativas', async () => {
    const { db } = clienteFalso({
      errorConocimiento: { message: 'fallo' },
      similares: [{ propiedad_id: 'a', similitud: 0.7 }],
      filas: [filasPublicadas[0]],
    })

    const contexto = await recuperarContexto(db, OPCIONES)

    expect(contexto.conocimiento).toEqual([])
    expect(contexto.alternativas.map((a) => a.titulo)).toEqual(['Casa A'])
  })

  it('sin propiedades similares no consulta la tabla de propiedades', async () => {
    const { db, from } = clienteFalso({ similares: [], conocimiento: [{ titulo: 'T', contenido: 'C', similitud: 0.5 }] })

    const contexto = await recuperarContexto(db, OPCIONES)

    expect(from).not.toHaveBeenCalled()
    expect(contexto.alternativas).toEqual([])
    expect(contexto.conocimiento).toHaveLength(1)
  })

  it('una consulta vacía devuelve CONTEXTO_VACIO sin embeber ni consultar', async () => {
    const { db, rpc, from } = clienteFalso()

    const contexto = await recuperarContexto(db, { ...OPCIONES, consulta: '   ' })

    expect(contexto).toEqual(CONTEXTO_VACIO)
    expect(calcularEmbedding).not.toHaveBeenCalled()
    expect(rpc).not.toHaveBeenCalled()
    expect(from).not.toHaveBeenCalled()
  })

  it('si calcularEmbedding lanza, no hay conocimiento pero las alternativas igual llegan (no dependen de Ollama)', async () => {
    vi.mocked(calcularEmbedding).mockRejectedValue(new Error('Ollama caído'))
    const { db, rpc } = clienteFalso({ similares: [{ propiedad_id: 'a', similitud: 0.7 }], filas: [filasPublicadas[0]] })

    const contexto = await recuperarContexto(db, OPCIONES)

    expect(contexto.conocimiento).toEqual([])
    expect(contexto.alternativas.map((a) => a.titulo)).toEqual(['Casa A'])
    expect(rpc).not.toHaveBeenCalledWith('buscar_conocimiento', expect.anything())
    expect(avisoConsola).toHaveBeenCalled()
  })

  it('si todo falla, devuelve CONTEXTO_VACIO y no propaga el error', async () => {
    vi.mocked(calcularEmbedding).mockRejectedValue(new Error('Ollama caído'))
    const { db, rpc } = clienteFalso()
    rpc.mockRejectedValue(new Error('base caída'))

    await expect(recuperarContexto(db, OPCIONES)).resolves.toEqual(CONTEXTO_VACIO)
  })
})
