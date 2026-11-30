import { NextResponse } from 'next/server'
import { crearClienteServidor } from '@/lib/supabase/cliente-servidor'
import { emitirTicket, VIGENCIA_TICKET_S } from '@/lib/tiempo-real/ticket'

const SIN_CACHE = { 'Cache-Control': 'no-store' }

/**
 * Ticket de 60 s para abrir el WebSocket de tiempo real. Solo con sesión: la
 * identidad la da auth.getUser() en el servidor (no la cookie sin verificar).
 * GET sin efectos: emitir un ticket no cambia nada, y el WebSocket además
 * comprueba el Origin.
 */
export async function GET() {
  const supabase = await crearClienteServidor()
  const { data } = await supabase.auth.getUser()
  if (!data.user) return NextResponse.json({ error: 'Sin sesión' }, { status: 401, headers: SIN_CACHE })

  const url = process.env.NEXT_PUBLIC_TIEMPO_REAL_URL?.trim()
  if (!url) return NextResponse.json({ error: 'Tiempo real no configurado' }, { status: 503, headers: SIN_CACHE })

  try {
    const ticket = await emitirTicket(data.user.id, process.env.TIEMPO_REAL_SECRETO)
    return NextResponse.json({ ticket, url, vigenciaSegundos: VIGENCIA_TICKET_S }, { headers: SIN_CACHE })
  } catch {
    return NextResponse.json({ error: 'Tiempo real no configurado' }, { status: 503, headers: SIN_CACHE })
  }
}
