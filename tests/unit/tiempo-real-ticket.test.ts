import { describe, it, expect, vi } from 'vitest'
import { SignJWT } from 'jose'

vi.mock('server-only', () => ({}))

import { emitirTicket, verificarTicket, ErrorTicket, VIGENCIA_TICKET_S } from '@/lib/tiempo-real/ticket'

const USUARIO = '0b8e6f0e-3c2a-4d5e-9f10-1a2b3c4d5e6f'
const SECRETO = 'a'.repeat(32)
const OTRO_SECRETO = 'b'.repeat(32)
const SECRETO_CORTO = 'a'.repeat(31)
const AHORA = new Date('2026-06-01T12:00:00Z')

function en(segundos: number): Date {
  return new Date(AHORA.getTime() + segundos * 1000)
}

/** Firma un ticket a mano con jose, con emisor y audiencia configurables. */
function firmarPersonalizado(
  sub: string,
  secreto: string,
  { emisor = 'portal-inmobiliario', audiencia = 'portal-tiempo-real' } = {},
): Promise<string> {
  const iat = Math.floor(AHORA.getTime() / 1000)
  return new SignJWT({})
    .setProtectedHeader({ alg: 'HS256', typ: 'JWT' })
    .setSubject(sub)
    .setIssuer(emisor)
    .setAudience(audiencia)
    .setIssuedAt(iat)
    .setExpirationTime(iat + VIGENCIA_TICKET_S)
    .sign(new TextEncoder().encode(secreto))
}

describe('ticket de tiempo real', () => {
  it('emitir y verificar devuelve el id del usuario', async () => {
    const ticket = await emitirTicket(USUARIO, SECRETO, AHORA)

    await expect(verificarTicket(ticket, SECRETO, AHORA)).resolves.toBe(USUARIO)
  })

  it('rechaza un ticket verificado con otro secreto (y acepta el correcto)', async () => {
    const ticket = await emitirTicket(USUARIO, SECRETO, AHORA)

    await expect(verificarTicket(ticket, SECRETO, AHORA)).resolves.toBe(USUARIO)
    await expect(verificarTicket(ticket, OTRO_SECRETO, AHORA)).rejects.toBeInstanceOf(ErrorTicket)
  })

  it('rechaza un ticket vencido a los 61 s (y acepta uno a los 59 s)', async () => {
    const ticket = await emitirTicket(USUARIO, SECRETO, AHORA)

    await expect(verificarTicket(ticket, SECRETO, en(59))).resolves.toBe(USUARIO)
    await expect(verificarTicket(ticket, SECRETO, en(61))).rejects.toBeInstanceOf(ErrorTicket)
  })

  it('rechaza un ticket con la firma alterada (y acepta el original)', async () => {
    const ticket = await emitirTicket(USUARIO, SECRETO, AHORA)
    const [cabecera, cuerpo, firma] = ticket.split('.')
    // Cambiar el primer carácter de la firma altera los 6 bits significativos.
    const firmaAlterada = (firma[0] === 'A' ? 'B' : 'A') + firma.slice(1)
    const alterado = [cabecera, cuerpo, firmaAlterada].join('.')

    await expect(verificarTicket(ticket, SECRETO, AHORA)).resolves.toBe(USUARIO)
    await expect(verificarTicket(alterado, SECRETO, AHORA)).rejects.toBeInstanceOf(ErrorTicket)
  })

  it('rechaza un ticket sin firma con alg none (y acepta uno HS256 con las mismas reclamaciones)', async () => {
    const iat = Math.floor(AHORA.getTime() / 1000)
    const codificar = (objeto: unknown) => Buffer.from(JSON.stringify(objeto)).toString('base64url')
    const reclamaciones = { sub: USUARIO, iss: 'portal-inmobiliario', aud: 'portal-tiempo-real', iat, exp: iat + VIGENCIA_TICKET_S }
    const sinFirma = `${codificar({ alg: 'none', typ: 'JWT' })}.${codificar(reclamaciones)}.`

    await expect(verificarTicket(await firmarPersonalizado(USUARIO, SECRETO), SECRETO, AHORA)).resolves.toBe(USUARIO)
    await expect(verificarTicket(sinFirma, SECRETO, AHORA)).rejects.toBeInstanceOf(ErrorTicket)
  })

  it('rechaza un ticket firmado con otro emisor (y acepta el emisor correcto)', async () => {
    const correcto = await firmarPersonalizado(USUARIO, SECRETO)
    const otroEmisor = await firmarPersonalizado(USUARIO, SECRETO, { emisor: 'otra-app' })

    await expect(verificarTicket(correcto, SECRETO, AHORA)).resolves.toBe(USUARIO)
    await expect(verificarTicket(otroEmisor, SECRETO, AHORA)).rejects.toBeInstanceOf(ErrorTicket)
  })

  it('rechaza un ticket firmado con otra audiencia (y acepta la audiencia correcta)', async () => {
    const correcto = await firmarPersonalizado(USUARIO, SECRETO)
    const otraAudiencia = await firmarPersonalizado(USUARIO, SECRETO, { audiencia: 'supabase' })

    await expect(verificarTicket(correcto, SECRETO, AHORA)).resolves.toBe(USUARIO)
    await expect(verificarTicket(otraAudiencia, SECRETO, AHORA)).rejects.toBeInstanceOf(ErrorTicket)
  })

  it('emitir rechaza un secreto de menos de 32 caracteres o ausente (y acepta uno de 32)', async () => {
    await expect(emitirTicket(USUARIO, SECRETO, AHORA)).resolves.toEqual(expect.any(String))

    await expect(emitirTicket(USUARIO, SECRETO_CORTO, AHORA)).rejects.toBeInstanceOf(ErrorTicket)
    await expect(emitirTicket(USUARIO, undefined, AHORA)).rejects.toBeInstanceOf(ErrorTicket)
  })

  it('verificar rechaza un secreto de menos de 32 caracteres o ausente (y acepta el bueno)', async () => {
    const ticket = await emitirTicket(USUARIO, SECRETO, AHORA)

    await expect(verificarTicket(ticket, SECRETO, AHORA)).resolves.toBe(USUARIO)
    await expect(verificarTicket(ticket, SECRETO_CORTO, AHORA)).rejects.toBeInstanceOf(ErrorTicket)
    await expect(verificarTicket(ticket, undefined, AHORA)).rejects.toBeInstanceOf(ErrorTicket)
  })

  it('rechaza un sub que no es uuid (y acepta uno válido)', async () => {
    const valido = await firmarPersonalizado(USUARIO, SECRETO)
    const noUuid = await firmarPersonalizado('no-es-un-uuid', SECRETO)

    await expect(verificarTicket(valido, SECRETO, AHORA)).resolves.toBe(USUARIO)
    await expect(verificarTicket(noUuid, SECRETO, AHORA)).rejects.toBeInstanceOf(ErrorTicket)
  })
})
