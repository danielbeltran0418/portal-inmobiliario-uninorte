import { describe, it, expect, vi, beforeEach } from 'vitest'
import { NextRequest } from 'next/server'

vi.mock('server-only', () => ({}))

// Las rutas de cron ya no hacen el trabajo: lo encolan para los workers.
const { publicarTarea } = vi.hoisted(() => ({ publicarTarea: vi.fn() }))
vi.mock('@/lib/colas/publicador', async () => {
  class ErrorCola extends Error {
    constructor(readonly codigo: string, mensaje: string) { super(mensaje) }
  }
  return { publicarTarea, ErrorCola }
})

const { GET: getBusquedas } = await import('@/app/api/cron/notificar-busquedas/route')
const { GET: getLeads } = await import('@/app/api/cron/procesar-leads/route')

const RUTAS = [
  { nombre: 'notificar-busquedas', GET: getBusquedas, tarea: 'busquedas.notificar' },
  { nombre: 'procesar-leads', GET: getLeads, tarea: 'leads.barrer' },
] as const

const peticion = (ruta: string, token?: string) =>
  new NextRequest(`http://localhost:3000/api/cron/${ruta}`, token ? { headers: { authorization: `Bearer ${token}` } } : {})

describe.each(RUTAS)('ruta /api/cron/$nombre', ({ nombre, GET, tarea }) => {
  beforeEach(() => {
    vi.clearAllMocks()
    process.env.CRON_SECRET = 'secreto-cron-test'
    publicarTarea.mockImplementation(async (_t: string, _d: unknown, { id }: { id: string }) => id)
  })

  it('rechaza sin token o con token incorrecto (401) y no encola; con el token correcto encola (202)', async () => {
    expect((await GET(peticion(nombre))).status).toBe(401)
    expect((await GET(peticion(nombre, 'token-falso'))).status).toBe(401)
    expect(publicarTarea).not.toHaveBeenCalled()

    const res = await GET(peticion(nombre, 'secreto-cron-test'))
    expect(res.status).toBe(202)
    expect(publicarTarea).toHaveBeenCalledTimes(1)
    expect(publicarTarea).toHaveBeenCalledWith(tarea, {}, { id: expect.stringMatching(new RegExp(`^${tarea}:http:`)) })
    expect(await res.json()).toEqual({ ok: true, encolada: expect.stringMatching(new RegExp(`^${tarea}:http:`)) })
  })

  it('responde 503 si el broker no esta disponible', async () => {
    publicarTarea.mockRejectedValueOnce(new Error('ECONNREFUSED'))
    const res = await GET(peticion(nombre, 'secreto-cron-test'))
    expect(res.status).toBe(503)
  })
})
