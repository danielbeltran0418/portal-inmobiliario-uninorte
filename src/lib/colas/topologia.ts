import type { Channel } from 'amqplib'
import { NOMBRES_TAREAS, type NombreTarea } from './contratos'

/**
 * Topología de RabbitMQ. Todo es durable: sobrevive a reiniciar el broker.
 *
 *   portal.tareas (direct) --tarea--> portal.<tarea>            la cola de trabajo
 *   portal.reintentos (direct) --tarea--> portal.<tarea>.reintento
 *        sin consumidores: el mensaje espera su `expiration` y, al vencer,
 *        RabbitMQ lo devuelve a portal.tareas con la misma routing key.
 *   portal.muertos (fanout) --> portal.muertos                 la DLQ
 *        recibe lo que agotó los reintentos o no cumplía el contrato.
 *
 * Declarar es idempotente: publicador, workers y programador llaman a
 * declararTopologia() al conectar y no importa quién llega primero.
 */

export const EXCHANGE_TAREAS = 'portal.tareas'
export const EXCHANGE_REINTENTOS = 'portal.reintentos'
export const EXCHANGE_MUERTOS = 'portal.muertos'
export const COLA_MUERTOS = 'portal.muertos'
/**
 * Eventos en tiempo real (Fase 4): topic, routing key = tipo de evento. Cada
 * servidor WebSocket se suscribe con su propia cola exclusiva y temporal. Los
 * mensajes no son persistentes: un aviso viejo no le sirve a nadie.
 */
export const EXCHANGE_EVENTOS = 'portal.eventos'

export const colaDe = (tarea: NombreTarea): string => `portal.${tarea}`
export const colaReintentoDe = (tarea: NombreTarea): string => `portal.${tarea}.reintento`

/** Cabeceras propias. Los valores nunca llevan datos personales. */
export const CABECERA_INTENTOS = 'x-portal-intentos'
export const CABECERA_MOTIVO = 'x-portal-motivo'
export const CABECERA_TAREA = 'x-portal-tarea'

export async function declararTopologia(canal: Channel): Promise<void> {
  await canal.assertExchange(EXCHANGE_TAREAS, 'direct', { durable: true })
  await canal.assertExchange(EXCHANGE_REINTENTOS, 'direct', { durable: true })
  await canal.assertExchange(EXCHANGE_MUERTOS, 'fanout', { durable: true })
  await canal.assertExchange(EXCHANGE_EVENTOS, 'topic', { durable: true })
  await canal.assertQueue(COLA_MUERTOS, { durable: true })
  await canal.bindQueue(COLA_MUERTOS, EXCHANGE_MUERTOS, '')

  for (const tarea of NOMBRES_TAREAS) {
    await canal.assertQueue(colaDe(tarea), {
      durable: true,
      // Un reject/nack sin requeue (p. ej. si el worker muere a mitad de un
      // rechazo) también acaba en la DLQ en lugar de perderse.
      deadLetterExchange: EXCHANGE_MUERTOS,
    })
    await canal.bindQueue(colaDe(tarea), EXCHANGE_TAREAS, tarea)

    await canal.assertQueue(colaReintentoDe(tarea), {
      durable: true,
      deadLetterExchange: EXCHANGE_TAREAS,
      deadLetterRoutingKey: tarea,
    })
    await canal.bindQueue(colaReintentoDe(tarea), EXCHANGE_REINTENTOS, tarea)
  }
}
