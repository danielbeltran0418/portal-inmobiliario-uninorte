import { NextRequest } from 'next/server'
import { dispararTarea } from '@/lib/colas/disparo-http'

/** Encola el envío de alertas de búsquedas (lo procesa el worker de busquedas.notificar). */
export async function GET(req: NextRequest) {
  return dispararTarea(req.headers.get('authorization'), 'busquedas.notificar')
}
