import { describe, it, expect, vi } from 'vitest'
import type { SupabaseClient } from '@supabase/supabase-js'
import { listarPropiedadesPublicas, TAMANO_PAGINA } from '@/lib/catalogo/consultas'

/** Cliente falso encadenable (mismo patron que consultas-catalogo.test.ts). */
function clienteFalso(error: object | null = null) {
  const q = {
    select: vi.fn(), eq: vi.fn(), in: vi.fn(), gte: vi.fn(), lte: vi.fn(), or: vi.fn(),
    order: vi.fn(), range: vi.fn(), limit: vi.fn(),
  }
  for (const metodo of ['select', 'eq', 'in', 'gte', 'lte', 'or', 'order'] as const) q[metodo].mockReturnValue(q)
  q.range.mockResolvedValue({ data: [], error, count: 0 })
  q.limit.mockResolvedValue({ data: [], error })
  return { q, db: { from: vi.fn().mockReturnValue(q) } as unknown as SupabaseClient }
}

const FILTRO_ILIKE = 'titulo.ilike."*luminoso*",descripcion.ilike."*luminoso*"'
const fila = (id: string, titulo = 'Casa') => ({ id, titulo })

describe('listarPropiedadesPublicas con ranking semántico (búsqueda híbrida)', () => {
  it('une el ILIKE con los ids del ranking en un solo or() y ordena por similitud', async () => {
    const { db, q } = clienteFalso()
    // La base devuelve las filas en otro orden: el resultado sigue al ranking.
    q.limit.mockResolvedValueOnce({ data: [fila('p1'), fila('p3'), fila('p2')], error: null })
    const ranking = new Map([['p1', 0.5], ['p2', 0.9], ['p3', 0.7]])

    const resultado = await listarPropiedadesPublicas(
      db, 'barrio-id', { pagina: 1, texto: 'luminoso', operacion: 'venta' }, ranking,
    )

    expect(q.or).toHaveBeenCalledTimes(1)
    expect(q.or).toHaveBeenCalledWith(`${FILTRO_ILIKE},id.in.(p1,p2,p3)`)
    expect(q.eq).toHaveBeenCalledWith('operacion', 'venta')
    expect(resultado.propiedades.map((p) => p.id)).toEqual(['p2', 'p3', 'p1'])
    expect(resultado.total).toBe(3)
    expect(q.range).not.toHaveBeenCalled()
  })

  it('lo que trae el texto literal en el título va primero, aunque no esté en el ranking', async () => {
    const { db, q } = clienteFalso()
    // p-literal solo entró por el ILIKE (sin indexar todavía): igual encabeza.
    q.limit.mockResolvedValueOnce({
      data: [fila('p1'), fila('p-literal', 'Apartamento LUMINOSO en Riomar'), fila('p2')], error: null,
    })
    const ranking = new Map([['p1', 0.95], ['p2', 0.6]])

    const resultado = await listarPropiedadesPublicas(db, 'barrio-id', { pagina: 1, texto: 'luminoso' }, ranking)

    expect(resultado.propiedades.map((p) => p.id)).toEqual(['p-literal', 'p1', 'p2'])
  })

  it('con el ranking vacío sigue buscando por palabras (no devuelve vacío sin consultar)', async () => {
    const { db, q } = clienteFalso()
    q.limit.mockResolvedValueOnce({ data: [fila('p9', 'Casa luminoso')], error: null })

    const resultado = await listarPropiedadesPublicas(db, 'barrio-id', { pagina: 1, texto: 'luminoso' }, new Map())

    expect(q.or).toHaveBeenCalledWith(FILTRO_ILIKE)
    expect(resultado.propiedades.map((p) => p.id)).toEqual(['p9'])
  })

  it('pagina en memoria con TAMANO_PAGINA y acota las filas', async () => {
    const { db, q } = clienteFalso()
    const n = TAMANO_PAGINA + 2
    const ids = Array.from({ length: n }, (_, i) => `p${i}`)
    const ranking = new Map(ids.map((id, i): [string, number] => [id, 1 - i / 100]))
    const filas = [...ids].reverse().map((id) => fila(id))

    q.limit.mockResolvedValueOnce({ data: filas, error: null })
    const pagina1 = await listarPropiedadesPublicas(db, 'barrio-id', { pagina: 1, texto: 'luminoso' }, ranking)
    expect(pagina1.propiedades).toHaveLength(TAMANO_PAGINA)
    expect(pagina1.propiedades[0]!.id).toBe('p0')
    expect(pagina1.total).toBe(n)
    expect(q.limit).toHaveBeenCalledWith(300)

    q.limit.mockResolvedValueOnce({ data: filas, error: null })
    const pagina2 = await listarPropiedadesPublicas(db, 'barrio-id', { pagina: 2, texto: 'luminoso' }, ranking)
    expect(pagina2.propiedades.map((p) => p.id)).toEqual([`p${TAMANO_PAGINA}`, `p${TAMANO_PAGINA + 1}`])
  })

  it('un error de la consulta lanza el mismo mensaje genérico', async () => {
    const { db, q } = clienteFalso()
    q.limit.mockResolvedValueOnce({ data: null, error: { message: 'detalle interno' } })

    await expect(
      listarPropiedadesPublicas(db, 'barrio-id', { pagina: 1, texto: 'luminoso' }, new Map([['p1', 0.5]])),
    ).rejects.toThrow('No se pudo cargar el catálogo')
  })

  it('con ranking pero sin texto usa el camino normal con range', async () => {
    const { db, q } = clienteFalso()

    await listarPropiedadesPublicas(db, 'barrio-id', { pagina: 1 }, new Map([['p1', 0.5]]))

    expect(q.range).toHaveBeenCalledWith(0, TAMANO_PAGINA - 1)
    expect(q.or).not.toHaveBeenCalled()
  })

  it('con ranking null y texto usa el filtro ILIKE como antes', async () => {
    const { db, q } = clienteFalso()

    await listarPropiedadesPublicas(db, 'barrio-id', { pagina: 1, texto: 'luminoso' }, null)

    expect(q.or).toHaveBeenCalledWith(FILTRO_ILIKE)
    expect(q.range).toHaveBeenCalledWith(0, TAMANO_PAGINA - 1)
  })
})
