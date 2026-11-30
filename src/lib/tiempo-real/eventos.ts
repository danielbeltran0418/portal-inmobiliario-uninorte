import { z } from 'zod'

/**
 * Eventos en tiempo real: RabbitMQ (exchange portal.eventos) -> servidor
 * WebSocket -> navegador.
 *
 * Un evento NO lleva contenido: solo qué cambió (ids) y a quién avisar. El
 * navegador, al recibirlo, vuelve a pedir la página con SU sesión, y RLS decide
 * qué ve. Así un evento mal enrutado no puede filtrar ningún dato.
 *
 * Módulo puro: lo usan el servidor de Next, los workers, el servidor WebSocket
 * y el navegador.
 */

export const TIPOS_EVENTO = ['conversacion.actualizada'] as const
export type TipoEvento = (typeof TIPOS_EVENTO)[number]

/** Un evento va a pocas personas (comprador y vendedor); el tope evita abusos. */
export const MAXIMO_DESTINATARIOS = 10

const datosEvento = z.strictObject({
  leadId: z.uuid().optional(),
  conversacionId: z.uuid().optional(),
})

/** Lo que viaja por RabbitMQ (incluye a quién entregarlo). */
export const esquemaEvento = z.strictObject({
  tipo: z.enum(TIPOS_EVENTO),
  destinatarios: z.array(z.uuid()).min(1).max(MAXIMO_DESTINATARIOS),
  datos: datosEvento,
})
export type Evento = z.infer<typeof esquemaEvento>

/** Lo que recibe el navegador: sin la lista de destinatarios. */
export const esquemaMensajeCliente = z.discriminatedUnion('tipo', [
  z.strictObject({ tipo: z.literal('latido') }),
  z.strictObject({ tipo: z.enum(TIPOS_EVENTO), datos: datosEvento }),
])
export type MensajeCliente = z.infer<typeof esquemaMensajeCliente>

/** Subprotocolo de la conexión. El ticket viaja como segundo subprotocolo. */
export const SUBPROTOCOLO = 'portal.v1'

/** Cada cuánto el servidor manda ping y latido. */
export const INTERVALO_LATIDO_MS = 30_000
/** El navegador da la conexión por muerta si pasa esto sin recibir nada. */
export const SILENCIO_MAXIMO_MS = 2.5 * INTERVALO_LATIDO_MS
