import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

vi.mock('server-only', () => ({}))

const { connectMock } = vi.hoisted(() => ({ connectMock: vi.fn() }))

vi.mock('amqplib', () => ({ connect: connectMock }))

import { cerrarPublicador, publicarEvento } from '@/lib/colas/publicador'

const UUID = '0b8e6f0e-3c2a-4d5e-9f10-1a2b3c4d5e6f'
const OTRO_UUID = '7c1d2e3f-4a5b-4c6d-8e7f-9a0b1c2d3e4f'

function crearBrokerFalso() {
  const publish = vi.fn((
    _exchange: string,
    _clave: string,
    _contenido: Buffer,
    _opciones: unknown,
    cb: (error?: Error | null) => void,
  ) => cb(null))
  const canal = {
    assertExchange: vi.fn().mockResolvedValue({}),
    assertQueue: vi.fn().mockResolvedValue({}),
    bindQueue: vi.fn().mockResolvedValue({}),
    publish,
    on: vi.fn(),
  }
  const modelo = {
    createConfirmChannel: vi.fn().mockResolvedValue(canal),
    on: vi.fn(),
    close: vi.fn().mockResolvedValue(undefined),
  }
  return { modelo, publish }
}

function eventoValido() {
  return {
    tipo: 'conversacion.actualizada' as const,
    destinatarios: [UUID, OTRO_UUID],
    datos: { leadId: UUID },
  }
}

describe('publicarEvento', () => {
  let urlOriginal: string | undefined

  beforeEach(() => {
    urlOriginal = process.env.RABBITMQ_URL
    connectMock.mockReset()
    connectMock.mockRejectedValue(new Error('broker no disponible'))
    vi.spyOn(console, 'warn').mockImplementation(() => undefined)
  })

  afterEach(async () => {
    await cerrarPublicador()
    if (urlOriginal === undefined) delete process.env.RABBITMQ_URL
    else process.env.RABBITMQ_URL = urlOriginal
    vi.restoreAllMocks()
  })

  it('publica un evento válido en portal.eventos con la tipo como routing key, no persistente, y devuelve true', async () => {
    process.env.RABBITMQ_URL = 'amqp://broker-falso.test'
    const { modelo, publish } = crearBrokerFalso()
    connectMock.mockResolvedValue(modelo)

    const resultado = await publicarEvento(eventoValido())

    expect(resultado).toBe(true)
    expect(publish).toHaveBeenCalledTimes(1)
    const [exchange, clave, contenido, opciones] = publish.mock.calls[0]
    expect(exchange).toBe('portal.eventos')
    expect(clave).toBe('conversacion.actualizada')
    expect(opciones).toEqual(expect.objectContaining({ persistent: false, type: 'conversacion.actualizada' }))
    expect(JSON.parse((contenido as Buffer).toString('utf8'))).toEqual(eventoValido())
  })

  it('un evento inválido (destinatarios vacío) devuelve false sin publicar ni conectar (y el válido sí publica)', async () => {
    process.env.RABBITMQ_URL = 'amqp://broker-falso.test'
    const { modelo, publish } = crearBrokerFalso()
    connectMock.mockResolvedValue(modelo)

    expect(await publicarEvento(eventoValido())).toBe(true)
    expect(publish).toHaveBeenCalledTimes(1)

    const invalido = await publicarEvento({ ...eventoValido(), destinatarios: [] })

    expect(invalido).toBe(false)
    expect(publish).toHaveBeenCalledTimes(1)
    expect(connectMock).toHaveBeenCalledTimes(1)
  })

  it('si la conexión con el broker falla devuelve false sin lanzar (y se recupera en el siguiente intento)', async () => {
    process.env.RABBITMQ_URL = 'amqp://broker-falso.test'

    await expect(publicarEvento(eventoValido())).resolves.toBe(false)

    const { modelo, publish } = crearBrokerFalso()
    connectMock.mockResolvedValue(modelo)

    await expect(publicarEvento(eventoValido())).resolves.toBe(true)
    expect(publish).toHaveBeenCalledTimes(1)
  })
})
