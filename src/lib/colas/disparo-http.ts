import 'server-only'
import { NextResponse } from 'next/server'
import { cronAutorizado } from '@/lib/seguridad/secreto-cron'
import type { NombreTarea } from './contratos'
import { ErrorCola, publicarTarea } from './publicador'

type TareaPeriodica = Extract<NombreTarea, 'leads.barrer' | 'busquedas.notificar'>

/**
 * Disparo manual de una tarea periódica por HTTP (las antiguas rutas de cron).
 * La ruta ya no hace el trabajo: verifica CRON_SECRET, publica la tarea y
 * responde 202. El trabajo lo hace un worker; el programador
 * (npm run programador) la publica sola cada día.
 */
export async function dispararTarea(authorization: string | null, tarea: TareaPeriodica): Promise<NextResponse> {
  if (!cronAutorizado(authorization, process.env.CRON_SECRET)) {
    return new NextResponse('Unauthorized', { status: 401 })
  }
  try {
    // Id con la hora exacta: no consume el id del día que usa el programador.
    const id = await publicarTarea(tarea, {}, { id: `${tarea}:http:${new Date().toISOString()}` })
    return NextResponse.json({ ok: true, encolada: id }, { status: 202 })
  } catch (error) {
    console.error(`[colas] No se pudo encolar ${tarea}:`, error instanceof ErrorCola ? error.codigo : 'FALLO')
    return new NextResponse('Cola no disponible', { status: 503 })
  }
}
