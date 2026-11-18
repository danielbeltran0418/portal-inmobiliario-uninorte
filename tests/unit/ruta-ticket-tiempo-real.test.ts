import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

vi.mock('server-only', () => ({}))

const { getUserMock, emitirMock } = vi.hoisted(() => ({
  getUserMock: vi.fn(),
  emitirMock: vi.fn(),
}))

vi.mock('@/lib/supabase/cliente-servidor', () => ({
  crearClienteServidor: async () => ({ auth: { getUser: getUserMock } }),
}))

// Envuelve el emitirTicket real: se puede contar cuántas veces se llama sin
// perder la lógica de emisión (y así la prueba de verificación usa el código real).
vi.mock('@/lib/tiempo-real/ticket', async (importOriginal) => {
  const real = await importOriginal<typeof import('@/lib/tiempo-real/ticket')>()
  emitirMock.mockImplementation(real.emitirTicket)
  return { ...real, emitirTicket: emitirMock }
})

import { GET } from '@/app/api/tiempo-real/ticket/route'
import { verificarTicket } from '@/lib/tiempo-real/ticket'

const USUARIO = '0b8e6f0e-3c2a-4d5e-9f10-1a2b3c4d5e6f'
const SECRETO = 'a'.repeat(32)
const URL_TIEMPO_REAL = 'ws://127.0.0.1:56380'
const VARIABLES = ['NEXT_PUBLIC_TIEMPO_REAL_URL', 'TIEMPO_REAL_SECRETO'] as const

describe('ruta /api/tiempo-real/ticket', () => {
  const originales = Object.fromEntries(VARIABLES.map((v) => [v, process.env[v]]))

  beforeEach(() => {
    getUserMock.mockReset()
    emitirMock.mockClear()
    process.env.NEXT_PUBLIC_TIEMPO_REAL_URL = URL_TIEMPO_REAL
    process.env.TIEMPO_REAL_SECRETO = SECRETO
  })

  afterEach(() => {
    for (const variable of VARIABLES) {
      if (originales[variable] === undefined) delete process.env[variable]
      else process.env[variable] = originales[variable]
    }
  })

  it('sin usuario responde 401 y no emite ningún ticket (y con usuario sí se emite)', async () => {
    getUserMock.mockResolvedValue({ data: { user: null } })

    const respuesta = await GET()

    expect(respuesta.status).toBe(401)
    expect(await respuesta.json()).toEqual({ error: 'Sin sesión' })
    expect(emitirMock).not.toHaveBeenCalled()

    getUserMock.mockResolvedValue({ data: { user: { id: USUARIO } } })
    expect((await GET()).status).toBe(200)
    expect(emitirMock).toHaveBeenCalledTimes(1)
  })

  it('con usuario y configuración responde 200 con ticket, url y vigencia, sin caché', async () => {
    getUserMock.mockResolvedValue({ data: { user: { id: USUARIO } } })

    const respuesta = await GET()
    const cuerpo = await respuesta.json()

    expect(respuesta.status).toBe(200)
    expect(respuesta.headers.get('Cache-Control')).toBe('no-store')
    expect(cuerpo).toEqual({
      ticket: expect.any(String),
      url: URL_TIEMPO_REAL,
      vigenciaSegundos: 60,
    })
  })

  it('el ticket devuelto verifica con el secreto real y corresponde al id del usuario', async () => {
    getUserMock.mockResolvedValue({ data: { user: { id: USUARIO } } })

    const cuerpo = await (await GET()).json()

    await expect(verificarTicket(cuerpo.ticket, SECRETO)).resolves.toBe(USUARIO)
    await expect(verificarTicket(cuerpo.ticket, 'b'.repeat(32))).rejects.toThrow()
  })

  it('sin NEXT_PUBLIC_TIEMPO_REAL_URL responde 503 (y con la URL vuelve a 200)', async () => {
    getUserMock.mockResolvedValue({ data: { user: { id: USUARIO } } })
    delete process.env.NEXT_PUBLIC_TIEMPO_REAL_URL

    const sinUrl = await GET()
    expect(sinUrl.status).toBe(503)
    expect(await sinUrl.json()).toEqual({ error: 'Tiempo real no configurado' })
    expect(sinUrl.headers.get('Cache-Control')).toBe('no-store')

    process.env.NEXT_PUBLIC_TIEMPO_REAL_URL = URL_TIEMPO_REAL
    expect((await GET()).status).toBe(200)
  })

  it('con TIEMPO_REAL_SECRETO corto responde 503 (y con secreto válido vuelve a 200)', async () => {
    getUserMock.mockResolvedValue({ data: { user: { id: USUARIO } } })
    process.env.TIEMPO_REAL_SECRETO = 'a'.repeat(31)

    const corto = await GET()
    expect(corto.status).toBe(503)
    expect(await corto.json()).toEqual({ error: 'Tiempo real no configurado' })

    process.env.TIEMPO_REAL_SECRETO = SECRETO
    expect((await GET()).status).toBe(200)
  })
})
