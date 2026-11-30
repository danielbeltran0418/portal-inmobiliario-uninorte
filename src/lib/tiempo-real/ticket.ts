import 'server-only'
import { SignJWT, jwtVerify } from 'jose'
import { z } from 'zod'

/**
 * Ticket de conexión al servidor WebSocket: un JWT HS256 de 60 segundos que
 * emite Next (/api/tiempo-real/ticket) solo a quien tiene sesión, y que el
 * servidor WebSocket verifica en el handshake. No sirve para nada más: tiene su
 * propio secreto, emisor y audiencia, distintos de los de Supabase.
 */

export const VIGENCIA_TICKET_S = 60
const EMISOR = 'portal-inmobiliario'
const AUDIENCIA = 'portal-tiempo-real'
/** HS256 con menos de 256 bits de secreto es adivinable. */
const LARGO_MINIMO_SECRETO = 32

export class ErrorTicket extends Error {
  constructor(mensaje: string) {
    super(mensaje)
    this.name = 'ErrorTicket'
  }
}

function clave(secreto: string | undefined): Uint8Array {
  if (!secreto || secreto.length < LARGO_MINIMO_SECRETO) {
    throw new ErrorTicket(`TIEMPO_REAL_SECRETO falta o tiene menos de ${LARGO_MINIMO_SECRETO} caracteres`)
  }
  return new TextEncoder().encode(secreto)
}

export async function emitirTicket(usuarioId: string, secreto: string | undefined, ahora = new Date()): Promise<string> {
  const iat = Math.floor(ahora.getTime() / 1000)
  return new SignJWT({})
    .setProtectedHeader({ alg: 'HS256', typ: 'JWT' })
    .setSubject(usuarioId)
    .setIssuer(EMISOR)
    .setAudience(AUDIENCIA)
    .setIssuedAt(iat)
    .setExpirationTime(iat + VIGENCIA_TICKET_S)
    .sign(clave(secreto))
}

/** Devuelve el id del usuario. Lanza ErrorTicket si no es válido o venció. */
export async function verificarTicket(ticket: string, secreto: string | undefined, ahora = new Date()): Promise<string> {
  const k = clave(secreto)
  try {
    const { payload } = await jwtVerify(ticket, k, {
      algorithms: ['HS256'],
      issuer: EMISOR,
      audience: AUDIENCIA,
      currentDate: ahora,
      requiredClaims: ['sub', 'exp', 'iat'],
    })
    if (!z.uuid().safeParse(payload.sub).success) throw new ErrorTicket('Ticket sin usuario válido')
    return payload.sub as string
  } catch (error) {
    if (error instanceof ErrorTicket) throw error
    throw new ErrorTicket('Ticket inválido o vencido')
  }
}
