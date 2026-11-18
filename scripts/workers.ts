// Workers de RabbitMQ: consumen las colas portal.<tarea> (ver src/lib/colas/).
// Uso: npm run workers   (lee .env.local; necesita `npm run infra:arriba`)
//
// Si se cae la conexión con el broker, vuelve a conectar con espera creciente.
// Ctrl+C deja de recibir, espera a que terminen los mensajes en curso y sale.
import { connect, type ChannelModel } from 'amqplib'
import { NOMBRES_TAREAS } from '../src/lib/colas/contratos'
import { iniciarConsumidor, type Consumidor, type DependenciasConsumo } from '../src/lib/colas/consumidor'
import { marcarTareaProcesada, tareaYaProcesada } from '../src/lib/colas/idempotencia'
import { manejar } from '../src/lib/colas/manejadores'
import { declararTopologia } from '../src/lib/colas/topologia'

/** Mensajes simultáneos por worker. La IA y el correo son lentos: pocos a la vez. */
const PREFETCH = 4
const ESPERA_INICIAL_MS = 1_000
const ESPERA_MAXIMA_MS = 30_000

const registrar: DependenciasConsumo['registrar'] = (evento, detalle) => {
  console.log(`[workers] ${evento}`, JSON.stringify(detalle))
}

const deps: DependenciasConsumo = {
  manejar,
  yaProcesada: tareaYaProcesada,
  marcarProcesada: marcarTareaProcesada,
  registrar,
}

let deteniendo = false
let actual: { modelo: ChannelModel; consumidores: Consumidor[] } | null = null

async function conectar(): Promise<ChannelModel> {
  const url = process.env.RABBITMQ_URL?.trim()
  if (!url) throw new Error('Falta RABBITMQ_URL en .env.local (corre npm run entorno:generar)')

  const modelo = await connect(url)
  const canal = await modelo.createConfirmChannel()
  await declararTopologia(canal)
  await canal.prefetch(PREFETCH)

  const consumidores = await Promise.all(NOMBRES_TAREAS.map((tarea) => iniciarConsumidor(canal, tarea, deps)))
  actual = { modelo, consumidores }
  console.log(`[workers] escuchando: ${NOMBRES_TAREAS.join(', ')}`)
  return modelo
}

async function bucle(): Promise<void> {
  let espera = ESPERA_INICIAL_MS
  while (!deteniendo) {
    try {
      const modelo = await conectar()
      espera = ESPERA_INICIAL_MS
      await new Promise<void>((resolver) => {
        modelo.on('error', (error: Error) => console.error('[workers] error de conexión:', error.message))
        modelo.on('close', () => resolver())
      })
      actual = null
      if (!deteniendo) console.warn('[workers] conexión cerrada; reconectando…')
    } catch (error) {
      console.error('[workers] no se pudo conectar:', error instanceof Error ? error.message : error)
    }
    if (deteniendo) break
    await new Promise((resolver) => setTimeout(resolver, espera))
    espera = Math.min(espera * 2, ESPERA_MAXIMA_MS)
  }
}

async function detener(): Promise<void> {
  if (deteniendo) return
  deteniendo = true
  console.log('[workers] deteniendo: esperando los mensajes en curso…')
  if (actual) {
    await Promise.all(actual.consumidores.map((c) => c.detener()))
    await actual.modelo.close().catch(() => undefined)
  }
  process.exit(0)
}

process.on('SIGINT', () => void detener())
process.on('SIGTERM', () => void detener())

void bucle()
