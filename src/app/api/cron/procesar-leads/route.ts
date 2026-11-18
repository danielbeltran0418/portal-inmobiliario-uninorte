import { NextRequest } from 'next/server'
import { dispararTarea } from '@/lib/colas/disparo-http'

/** Encola el barrido de leads nuevos (lo procesa el worker de leads.barrer). */
export async function GET(req: NextRequest) {
  return dispararTarea(req.headers.get('authorization'), 'leads.barrer')
}
