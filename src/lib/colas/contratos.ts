import { z } from 'zod'

/**
 * Contratos de las tareas que viajan por RabbitMQ.
 *
 * Cada tarea tiene un nombre (que es también su routing key) y un esquema zod
 * para sus datos. Quien publica valida antes de enviar y el worker vuelve a
 * validar al recibir: un mensaje que no cumple el contrato va directo a la cola
 * de muertos, sin reintentos, porque reintentarlo daría el mismo resultado.
 *
 * Este módulo no importa nada del servidor: lo usan el publicador (Next), los
 * workers y el programador por igual.
 */

const uuid = z.uuid()

export const ESQUEMAS_TAREAS = {
  /** Abrir la conversación del asistente para un lead recién creado. */
  'lead.atender': z.strictObject({ leadId: uuid }),
  /** Barrido diario de leads nuevos que quedaron sin conversación. */
  'leads.barrer': z.strictObject({}),
  /** Correo a la otra parte cuando una visita se reserva, se mueve o se cancela. */
  'cita.avisar': z.strictObject({
    citaId: uuid,
    evento: z.enum(['reservada', 'movida', 'cancelada']),
    actorId: uuid,
  }),
  /** Envío diario de alertas de búsquedas guardadas. */
  'busquedas.notificar': z.strictObject({}),
  /** Recalcular (o retirar) el embedding de una propiedad tras un cambio. */
  'propiedad.indexar': z.strictObject({ propiedadId: uuid }),
} as const

export type NombreTarea = keyof typeof ESQUEMAS_TAREAS
export type DatosTarea<T extends NombreTarea> = z.infer<(typeof ESQUEMAS_TAREAS)[T]>

export const NOMBRES_TAREAS = Object.keys(ESQUEMAS_TAREAS) as NombreTarea[]

export const VERSION_SOBRE = 1

/**
 * El sobre que envuelve los datos. `id` identifica el trabajo para la
 * idempotencia: un UUID para tareas sueltas, o una clave determinista como
 * `busquedas.notificar:2026-11-18` para que dos programadores no dupliquen el
 * envío diario.
 */
export const esquemaSobre = z.strictObject({
  id: z.string().min(1).max(200).regex(/^[A-Za-z0-9:._-]+$/),
  tarea: z.enum(NOMBRES_TAREAS as [NombreTarea, ...NombreTarea[]]),
  version: z.literal(VERSION_SOBRE),
  creadoEn: z.iso.datetime(),
  datos: z.unknown(),
})

export interface Sobre<T extends NombreTarea = NombreTarea> {
  id: string
  tarea: T
  version: typeof VERSION_SOBRE
  creadoEn: string
  datos: DatosTarea<T>
}

export type ResultadoLectura =
  | { ok: true; sobre: Sobre }
  | { ok: false; motivo: string }

/** Construye un sobre validando los datos contra el contrato de la tarea. */
export function crearSobre<T extends NombreTarea>(
  tarea: T,
  datos: DatosTarea<T>,
  id: string,
  ahora: Date = new Date(),
): Sobre<T> {
  const validados = ESQUEMAS_TAREAS[tarea].parse(datos) as DatosTarea<T>
  return esquemaSobre.parse({
    id, tarea, version: VERSION_SOBRE, creadoEn: ahora.toISOString(), datos: validados,
  }) as Sobre<T>
}

/**
 * Lee el cuerpo de un mensaje recibido. Nunca lanza: devuelve el motivo del
 * rechazo para que el worker lo deje en la cola de muertos.
 */
export function leerSobre(contenido: Buffer | string): ResultadoLectura {
  let crudo: unknown
  try {
    crudo = JSON.parse(typeof contenido === 'string' ? contenido : contenido.toString('utf8'))
  } catch {
    return { ok: false, motivo: 'json_invalido' }
  }
  const sobre = esquemaSobre.safeParse(crudo)
  if (!sobre.success) return { ok: false, motivo: 'sobre_invalido' }
  const datos = ESQUEMAS_TAREAS[sobre.data.tarea].safeParse(sobre.data.datos)
  if (!datos.success) return { ok: false, motivo: 'datos_invalidos' }
  return { ok: true, sobre: { ...sobre.data, datos: datos.data } as Sobre }
}
