import { describe, it, expect, vi, beforeAll, afterAll, afterEach } from 'vitest'
import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { config } from 'dotenv'
import { connect, type ChannelModel, type ConfirmChannel } from 'amqplib'
import { NOMBRES_TAREAS, type NombreTarea, type Sobre } from '@/lib/colas/contratos'
import { iniciarConsumidor, ErrorPermanente, type Consumidor, type DependenciasConsumo } from '@/lib/colas/consumidor'
import {
  CABECERA_INTENTOS, CABECERA_MOTIVO, COLA_MUERTOS, EXCHANGE_TAREAS,
  colaDe, colaReintentoDe, declararTopologia,
} from '@/lib/colas/topologia'

vi.mock('server-only', () => ({}))
if (existsSync('.env.local')) config({ path: '.env.local', override: false, quiet: true })

const { publicarTarea, cerrarPublicador } = await import('@/lib/colas/publicador')

// El ciclo completo contra RabbitMQ real: publicador -> exchange -> cola ->
// consumidor -> (ack | reintento con TTL -> vuelta a la cola | DLQ).
// Los manejadores son falsos: aquí se prueba el transporte, no el trabajo.

let modelo: ChannelModel
let canal: ConfirmChannel
let consumidor: Consumidor | null = null

const COLAS = [COLA_MUERTOS, ...NOMBRES_TAREAS.flatMap((t) => [colaDe(t), colaReintentoDe(t)])]

async function esperar<T>(condicion: () => Promise<T | undefined | false>, ms = 15000): Promise<T> {
  const limite = Date.now() + ms
  for (;;) {
    const valor = await condicion()
    if (valor) return valor
    if (Date.now() > limite) throw new Error('Tiempo agotado esperando la condición')
    await new Promise((r) => setTimeout(r, 100))
  }
}

function depsFalsas(manejar: (s: Sobre) => Promise<void>): DependenciasConsumo & { procesadas: Set<string> } {
  const procesadas = new Set<string>()
  return {
    procesadas,
    manejar,
    yaProcesada: async (tarea: NombreTarea, id: string) => procesadas.has(`${tarea}|${id}`),
    marcarProcesada: async (tarea: NombreTarea, id: string) => { procesadas.add(`${tarea}|${id}`) },
  }
}

beforeAll(async () => {
  const url = process.env.RABBITMQ_URL
  if (!url) throw new Error('Falta RABBITMQ_URL (npm run entorno:generar y npm run infra:arriba)')
  modelo = await connect(url)
  canal = await modelo.createConfirmChannel()
  await declararTopologia(canal)
  for (const cola of COLAS) {
    const { consumerCount } = await canal.checkQueue(cola)
    if (consumerCount > 0) throw new Error(`La cola ${cola} tiene consumidores: detén npm run workers antes de esta suite`)
    await canal.purgeQueue(cola)
  }
})

afterEach(async () => {
  await consumidor?.detener()
  consumidor = null
  for (const cola of COLAS) await canal.purgeQueue(cola)
})

afterAll(async () => {
  await cerrarPublicador()
  await modelo?.close()
})

describe('colas de RabbitMQ (integración)', () => {
  it('lo publicado llega al manejador con sus datos, se confirma y la cola queda vacía', async () => {
    const leadId = randomUUID()
    const recibidos: Sobre[] = []
    const deps = depsFalsas(async (s) => { recibidos.push(s) })
    consumidor = await iniciarConsumidor(canal, 'lead.atender', deps)

    const id = await publicarTarea('lead.atender', { leadId })
    await esperar(async () => recibidos.length === 1)

    expect(recibidos[0]).toMatchObject({ id, tarea: 'lead.atender', datos: { leadId } })
    await esperar(async () => deps.procesadas.has(`lead.atender|${id}`))
    await esperar(async () => (await canal.checkQueue(colaDe('lead.atender'))).messageCount === 0)
  })

  it('un id repetido se procesa una sola vez (idempotencia)', async () => {
    const llamadas = vi.fn(async () => undefined)
    consumidor = await iniciarConsumidor(canal, 'busquedas.notificar', depsFalsas(llamadas))
    const id = `busquedas.notificar:prueba-${randomUUID().slice(0, 8)}`

    await publicarTarea('busquedas.notificar', {}, { id })
    await esperar(async () => llamadas.mock.calls.length === 1)
    await publicarTarea('busquedas.notificar', {}, { id })
    await publicarTarea('busquedas.notificar', {}, { id: `${id}-otro` })

    // El de id distinto sí entra: prueba de que la cola sigue viva tras el duplicado.
    await esperar(async () => llamadas.mock.calls.length >= 2)
    await new Promise((r) => setTimeout(r, 500))
    expect(llamadas).toHaveBeenCalledTimes(2)
  })

  it('un cuerpo que no cumple el contrato va a la DLQ con su motivo, sin pasar por el manejador', async () => {
    const manejar = vi.fn(async () => undefined)
    consumidor = await iniciarConsumidor(canal, 'cita.avisar', depsFalsas(manejar))

    canal.publish(EXCHANGE_TAREAS, 'cita.avisar', Buffer.from('{no es json'), { persistent: true })
    canal.publish(EXCHANGE_TAREAS, 'cita.avisar', Buffer.from(JSON.stringify({
      id: randomUUID(), tarea: 'cita.avisar', version: 1, creadoEn: new Date().toISOString(),
      datos: { citaId: 'no-es-uuid', evento: 'reservada', actorId: randomUUID() },
    })), { persistent: true })
    await canal.waitForConfirms()

    const motivos: string[] = []
    await esperar(async () => {
      const m = await canal.get(COLA_MUERTOS, { noAck: true })
      if (m) motivos.push(String(m.properties.headers?.[CABECERA_MOTIVO]))
      return motivos.length === 2
    })
    expect(motivos.sort()).toEqual(['datos_invalidos', 'json_invalido'])
    expect(manejar).not.toHaveBeenCalled()
  })

  it('un fallo pasa por la cola de reintento y vuelve sola tras el TTL; el segundo intento se confirma', async () => {
    let intentos = 0
    const deps = depsFalsas(async () => {
      intentos += 1
      if (intentos === 1) throw new Error('fallo transitorio')
    })
    consumidor = await iniciarConsumidor(canal, 'leads.barrer', deps)

    const id = await publicarTarea('leads.barrer', {})
    // Primer intento falla: el mensaje queda esperando en la cola de reintento.
    await esperar(async () => (await canal.checkQueue(colaReintentoDe('leads.barrer'))).messageCount === 1)
    expect(deps.procesadas.has(`leads.barrer|${id}`)).toBe(false)

    // Al vencer los 5 s de expiration, RabbitMQ lo devuelve a portal.leads.barrer.
    await esperar(async () => deps.procesadas.has(`leads.barrer|${id}`), 15000)
    expect(intentos).toBe(2)
    expect((await canal.checkQueue(COLA_MUERTOS)).messageCount).toBe(0)
  })

  it('un ErrorPermanente va directo a la DLQ, sin pasar por la cola de reintento', async () => {
    const manejar = vi.fn(async () => { throw new ErrorPermanente('no se arregla reintentando') })
    consumidor = await iniciarConsumidor(canal, 'lead.atender', depsFalsas(manejar))

    const id = await publicarTarea('lead.atender', { leadId: randomUUID() })
    const muerto = await esperar(async () => (await canal.get(COLA_MUERTOS, { noAck: true })) || undefined)

    expect(muerto.properties.messageId).toBe(id)
    expect(muerto.properties.headers?.[CABECERA_MOTIVO]).toBe('error_permanente')
    expect(muerto.properties.headers?.[CABECERA_INTENTOS]).toBeUndefined()
    expect((await canal.checkQueue(colaReintentoDe('lead.atender'))).messageCount).toBe(0)
    expect(manejar).toHaveBeenCalledTimes(1)
  })
})
