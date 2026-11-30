import type { ConfirmChannel, ConsumeMessage, Options } from 'amqplib'
import { leerSobre, type NombreTarea, type Sobre } from './contratos'
import {
  CABECERA_INTENTOS, CABECERA_MOTIVO, CABECERA_TAREA,
  EXCHANGE_MUERTOS, EXCHANGE_REINTENTOS, colaDe,
} from './topologia'

/**
 * Lógica de consumo, separada en dos partes:
 *   decidir()            pura: qué hacer con un mensaje (probada sin broker)
 *   iniciarConsumidor()  aplica la decisión sobre un canal de RabbitMQ
 *
 * Garantía: al menos una vez. Un mensaje solo se confirma (ack) cuando la tarea
 * terminó, o cuando ya quedó republicado en reintentos o en la DLQ con
 * confirmación del broker. La idempotencia (tareas_procesadas + manejadores
 * idempotentes) absorbe las entregas repetidas.
 */

/** Intentos totales: el primero más tres reintentos. */
export const MAXIMO_INTENTOS = 4
/** Espera antes de cada reintento: 5 s, 30 s y 2 min. */
export const DEMORAS_REINTENTO_MS = [5_000, 30_000, 120_000] as const

/** Un fallo que no se arregla reintentando: va directo a la DLQ. */
export class ErrorPermanente extends Error {
  constructor(mensaje: string, opciones?: { cause?: unknown }) {
    super(mensaje, opciones)
    this.name = 'ErrorPermanente'
  }
}

export type Decision =
  | { accion: 'ack'; motivo: 'procesada' | 'duplicada' }
  | { accion: 'reintentar'; intento: number; demoraMs: number }
  | { accion: 'muerto'; motivo: string }

export interface DependenciasConsumo {
  manejar: (sobre: Sobre) => Promise<void>
  yaProcesada: (tarea: NombreTarea, id: string) => Promise<boolean>
  marcarProcesada: (tarea: NombreTarea, id: string) => Promise<void>
  /** Registro de eventos. Recibe solo ids y motivos, nunca los datos. */
  registrar?: (evento: string, detalle: Record<string, string | number>) => void
}

export function intentosPrevios(mensaje: Pick<ConsumeMessage, 'properties'>): number {
  const valor = Number(mensaje.properties.headers?.[CABECERA_INTENTOS] ?? 0)
  return Number.isInteger(valor) && valor >= 0 ? valor : 0
}

function fallo(intentosHechos: number, error: unknown): Decision {
  if (error instanceof ErrorPermanente) return { accion: 'muerto', motivo: 'error_permanente' }
  const intento = intentosHechos + 1
  if (intento >= MAXIMO_INTENTOS) return { accion: 'muerto', motivo: 'reintentos_agotados' }
  return { accion: 'reintentar', intento, demoraMs: DEMORAS_REINTENTO_MS[intento - 1]! }
}

export async function decidir(
  contenido: Buffer,
  intentosHechos: number,
  deps: DependenciasConsumo,
): Promise<Decision> {
  const lectura = leerSobre(contenido)
  if (!lectura.ok) return { accion: 'muerto', motivo: lectura.motivo }
  const { sobre } = lectura

  try {
    if (await deps.yaProcesada(sobre.tarea, sobre.id)) return { accion: 'ack', motivo: 'duplicada' }
    await deps.manejar(sobre)
  } catch (error) {
    deps.registrar?.('tarea_fallida', {
      tarea: sobre.tarea, id: sobre.id, intento: intentosHechos + 1,
      error: error instanceof Error ? error.name : 'desconocido',
    })
    return fallo(intentosHechos, error)
  }

  try {
    await deps.marcarProcesada(sobre.tarea, sobre.id)
  } catch {
    // La tarea ya se hizo: no se reintenta por no poder anotarla. El costo es
    // que una entrega repetida la haría otra vez; los manejadores son
    // idempotentes por su cuenta donde eso importa (leads).
    deps.registrar?.('marca_fallida', { tarea: sobre.tarea, id: sobre.id })
  }
  return { accion: 'ack', motivo: 'procesada' }
}

function confirmarPublicacion(
  canal: ConfirmChannel, exchange: string, clave: string, contenido: Buffer, opciones: Options.Publish,
): Promise<void> {
  return new Promise((resolver, rechazar) => {
    canal.publish(exchange, clave, contenido, opciones, (error) => (error ? rechazar(error) : resolver()))
  })
}

/** Aplica la decisión. Si republicar falla, devuelve el mensaje a su cola. */
export async function aplicarDecision(
  canal: ConfirmChannel, tarea: NombreTarea, mensaje: ConsumeMessage, decision: Decision,
): Promise<void> {
  const base: Options.Publish = {
    persistent: true,
    contentType: 'application/json',
    messageId: mensaje.properties.messageId,
    type: mensaje.properties.type,
  }
  try {
    if (decision.accion === 'reintentar') {
      await confirmarPublicacion(canal, EXCHANGE_REINTENTOS, tarea, mensaje.content, {
        ...base,
        expiration: String(decision.demoraMs),
        headers: { ...mensaje.properties.headers, [CABECERA_INTENTOS]: decision.intento },
      })
    } else if (decision.accion === 'muerto') {
      await confirmarPublicacion(canal, EXCHANGE_MUERTOS, '', mensaje.content, {
        ...base,
        headers: {
          ...mensaje.properties.headers,
          [CABECERA_MOTIVO]: decision.motivo,
          [CABECERA_TAREA]: tarea,
        },
      })
    }
    canal.ack(mensaje)
  } catch {
    canal.nack(mensaje, false, true)
  }
}

export interface Consumidor {
  /** Deja de recibir y espera a que terminen los mensajes en curso. */
  detener: () => Promise<void>
}

export async function iniciarConsumidor(
  canal: ConfirmChannel,
  tarea: NombreTarea,
  deps: DependenciasConsumo,
): Promise<Consumidor> {
  const enCurso = new Set<Promise<void>>()

  const { consumerTag } = await canal.consume(colaDe(tarea), (mensaje) => {
    if (!mensaje) return // el broker canceló el consumidor (cola borrada)
    const trabajo = (async () => {
      const decision = await decidir(mensaje.content, intentosPrevios(mensaje), deps)
      deps.registrar?.(`decision_${decision.accion}`, {
        tarea, id: mensaje.properties.messageId ?? '-',
        ...(decision.accion === 'reintentar' ? { intento: decision.intento } : { motivo: decision.motivo }),
      })
      await aplicarDecision(canal, tarea, mensaje, decision)
    })()
    enCurso.add(trabajo)
    void trabajo.finally(() => enCurso.delete(trabajo))
  }, { noAck: false })

  return {
    async detener() {
      await canal.cancel(consumerTag).catch(() => undefined)
      await Promise.allSettled([...enCurso])
    },
  }
}
