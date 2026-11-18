import type { NombreTarea } from './contratos'

/**
 * Programa de tareas periódicas: reemplaza los cron de vercel.json. Las horas
 * están en UTC, igual que los cron que reemplaza ("0 6 * * *" y "0 8 * * *").
 */
export interface EntradaPrograma {
  tarea: Extract<NombreTarea, 'leads.barrer' | 'busquedas.notificar'>
  horaUtc: number
  minutoUtc: number
}

export const PROGRAMA: readonly EntradaPrograma[] = [
  { tarea: 'leads.barrer', horaUtc: 6, minutoUtc: 0 },
  { tarea: 'busquedas.notificar', horaUtc: 8, minutoUtc: 0 },
]

/** El próximo instante, estrictamente posterior a `ahora`, en que toca la entrada. */
export function proximaEjecucion(entrada: EntradaPrograma, ahora: Date): Date {
  const hoy = new Date(Date.UTC(
    ahora.getUTCFullYear(), ahora.getUTCMonth(), ahora.getUTCDate(), entrada.horaUtc, entrada.minutoUtc,
  ))
  if (hoy.getTime() > ahora.getTime()) return hoy
  return new Date(hoy.getTime() + 24 * 60 * 60 * 1000)
}

/**
 * Id determinista de la ejecución: la tarea y el día UTC. Si dos programadores
 * publican la misma ejecución, el worker procesa solo la primera
 * (tareas_procesadas).
 */
export function idEjecucion(tarea: NombreTarea, instante: Date): string {
  return `${tarea}:${instante.toISOString().slice(0, 10)}`
}
