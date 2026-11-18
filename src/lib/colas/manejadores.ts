import 'server-only'
import { procesarLeadIndividual, procesarLeadsNuevos } from '@/lib/ia/despachador'
import { enviarAvisoCita } from '@/lib/notificaciones/citas'
import { procesarNotificacionesBusquedas } from '@/lib/notificaciones/despachador'
import { indexarPropiedad } from '@/lib/rag/indexar'
import type { DatosTarea, NombreTarea, Sobre } from './contratos'

/**
 * Qué hace el worker con cada tarea. Un manejador que lanza hace que el
 * mensaje se reintente (o que vaya a la DLQ si lanza ErrorPermanente).
 */
export const MANEJADORES: { [T in NombreTarea]: (datos: DatosTarea<T>) => Promise<void> } = {
  // Idempotente por su cuenta: si la conversación del lead ya existe no hace
  // nada, y la base lo garantiza con UNIQUE (lead_id) en conversaciones_ia.
  'lead.atender': async ({ leadId }) => {
    await procesarLeadIndividual(leadId)
  },

  'leads.barrer': async () => {
    await procesarLeadsNuevos()
  },

  'cita.avisar': async ({ citaId, evento, actorId }) => {
    await enviarAvisoCita(citaId, evento, actorId)
  },

  // Cada envío exitoso actualiza ultima_notificacion_en, así que reintentar
  // solo vuelve a probar con las búsquedas que fallaron.
  'busquedas.notificar': async () => {
    const { fallidas } = await procesarNotificacionesBusquedas()
    if (fallidas > 0) throw new Error(`${fallidas} alertas de búsqueda fallaron`)
  },

  // Idempotente: compara la huella del texto antes de recalcular.
  'propiedad.indexar': async ({ propiedadId }) => {
    await indexarPropiedad(propiedadId)
  },
}

export function manejar(sobre: Sobre): Promise<void> {
  const manejador = MANEJADORES[sobre.tarea] as (datos: unknown) => Promise<void>
  return manejador(sobre.datos)
}
