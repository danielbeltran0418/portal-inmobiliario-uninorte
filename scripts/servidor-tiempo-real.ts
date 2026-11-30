// Servidor WebSocket del portal (Fase 4).
// Uso: npm run tiempo-real   (lee .env.local; necesita RabbitMQ)
//
// Escucha en TIEMPO_REAL_PUERTO (56380 por defecto) y reenvía al navegador los
// eventos de RabbitMQ (exchange portal.eventos). Si se cae la conexión con el
// broker, reconecta con espera creciente sin cerrar los WebSockets abiertos.
import { connect } from 'amqplib'
import { esquemaEvento } from '../src/lib/tiempo-real/eventos'
import { crearServidorTiempoReal } from '../src/lib/tiempo-real/servidor'
import { EXCHANGE_EVENTOS, declararTopologia } from '../src/lib/colas/topologia'

const PUERTO_POR_DEFECTO = 56380
/** Un evento que espera más que esto en la cola ya no le sirve a nadie. */
const VIDA_EVENTO_MS = 10_000
const ESPERA_INICIAL_MS = 1_000
const ESPERA_MAXIMA_MS = 30_000

function origenesPermitidos(): string[] {
  const app = process.env.NEXT_PUBLIC_APP_URL?.trim()
  if (!app) throw new Error('Falta NEXT_PUBLIC_APP_URL: es el único origen que puede conectarse')
  const origen = new URL(app).origin
  // 127.0.0.1 y localhost son orígenes distintos para el navegador.
  const alterno = origen.replace('://127.0.0.1', '://localhost')
  return [...new Set([origen, alterno])]
}

async function principal(): Promise<void> {
  const puerto = Number(process.env.TIEMPO_REAL_PUERTO ?? PUERTO_POR_DEFECTO)
  const servidor = await crearServidorTiempoReal({
    puerto,
    // En docker-compose escucha en 0.0.0.0 dentro del contenedor; el puerto se
    // publica solo en 127.0.0.1 del host. Fuera de Docker, solo en loopback.
    host: process.env.TIEMPO_REAL_HOST?.trim() || '127.0.0.1',
    secreto: process.env.TIEMPO_REAL_SECRETO ?? '',
    origenesPermitidos: origenesPermitidos(),
    registrar: (evento) => { if (evento !== 'conexion') console.log(`[tiempo-real] ${evento}`) },
  })
  console.log(`[tiempo-real] escuchando en el puerto ${servidor.puerto()}`)

  let deteniendo = false
  const detener = async () => {
    deteniendo = true
    await servidor.cerrar()
    process.exit(0)
  }
  process.on('SIGINT', () => void detener())
  process.on('SIGTERM', () => void detener())

  let espera = ESPERA_INICIAL_MS
  while (!deteniendo) {
    try {
      const url = process.env.RABBITMQ_URL?.trim()
      if (!url) throw new Error('Falta RABBITMQ_URL')
      const modelo = await connect(url)
      const canal = await modelo.createChannel()
      await declararTopologia(canal)
      const { queue } = await canal.assertQueue('', { exclusive: true, autoDelete: true, messageTtl: VIDA_EVENTO_MS })
      await canal.bindQueue(queue, EXCHANGE_EVENTOS, '#')
      await canal.consume(queue, (mensaje) => {
        if (!mensaje) return
        try {
          const evento = esquemaEvento.safeParse(JSON.parse(mensaje.content.toString('utf8')))
          if (evento.success) servidor.difundir(evento.data)
        } catch {
          // Cuerpo que no es JSON: se descarta.
        }
      }, { noAck: true })
      console.log('[tiempo-real] suscrito a portal.eventos')
      espera = ESPERA_INICIAL_MS
      await new Promise<void>((resolver) => {
        modelo.on('error', () => undefined)
        modelo.on('close', () => resolver())
      })
      if (!deteniendo) console.warn('[tiempo-real] conexión con RabbitMQ cerrada; reconectando…')
    } catch (error) {
      console.error('[tiempo-real] RabbitMQ no disponible:', error instanceof Error ? error.message : error)
    }
    if (deteniendo) break
    await new Promise((r) => setTimeout(r, espera))
    espera = Math.min(espera * 2, ESPERA_MAXIMA_MS)
  }
}

principal().catch((error) => {
  console.error('[tiempo-real] FALLA:', error instanceof Error ? error.message : error)
  process.exit(1)
})
