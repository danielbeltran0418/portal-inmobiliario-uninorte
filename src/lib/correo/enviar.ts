import 'server-only'
import { createTransport, type Transporter } from 'nodemailer'
import { Resend } from 'resend'

/**
 * Envío de correos transaccionales, con dos transportes:
 *   SMTP    si hay SMTP_HOST. En local apunta a Mailpit (docker-compose), que
 *           atrapa los correos y los muestra en http://127.0.0.1:56324.
 *   Resend  si no hay SMTP_HOST pero sí RESEND_API_KEY (el despliegue original).
 *
 * Remitente: CORREO_REMITENTE, o RESEND_FROM si no está.
 */

export interface Correo {
  para: string
  asunto: string
  html: string
  texto: string
}

export class ErrorCorreo extends Error {
  constructor(
    readonly codigo: 'SIN_CONFIGURAR' | 'FALLO',
    mensaje: string,
    opciones?: { cause?: unknown },
  ) {
    super(mensaje, opciones)
    this.name = 'ErrorCorreo'
  }
}

const PUERTO_SMTP_POR_DEFECTO = 25

const leer = (nombre: string): string | undefined => process.env[nombre]?.trim() || undefined

function remitente(): string | undefined {
  return leer('CORREO_REMITENTE') ?? leer('RESEND_FROM')
}

/** true si hay un transporte y un remitente configurados. */
export function correoConfigurado(): boolean {
  return Boolean(remitente() && (leer('SMTP_HOST') || leer('RESEND_API_KEY')))
}

let transporteSmtp: { clave: string; transporte: Transporter } | null = null

function obtenerTransporteSmtp(host: string): Transporter {
  const puerto = Number(leer('SMTP_PORT') ?? PUERTO_SMTP_POR_DEFECTO)
  const usuario = leer('SMTP_USER')
  const clave = `${host}:${puerto}:${usuario ?? ''}`
  if (transporteSmtp?.clave !== clave) {
    transporteSmtp = {
      clave,
      transporte: createTransport({
        host,
        port: puerto,
        secure: puerto === 465,
        auth: usuario ? { user: usuario, pass: leer('SMTP_PASS') ?? '' } : undefined,
      }),
    }
  }
  return transporteSmtp.transporte
}

export async function enviarCorreo(correo: Correo): Promise<void> {
  const desde = remitente()
  const host = leer('SMTP_HOST')
  const claveResend = leer('RESEND_API_KEY')
  if (!desde || (!host && !claveResend)) {
    throw new ErrorCorreo('SIN_CONFIGURAR', 'Falta SMTP_HOST o RESEND_API_KEY, o el remitente (CORREO_REMITENTE/RESEND_FROM)')
  }

  if (host) {
    try {
      await obtenerTransporteSmtp(host).sendMail({
        from: desde, to: correo.para, subject: correo.asunto, html: correo.html, text: correo.texto,
      })
    } catch (error) {
      throw new ErrorCorreo('FALLO', 'Fallo el envío por SMTP', { cause: error })
    }
    return
  }

  const { error } = await new Resend(claveResend).emails.send({
    from: desde, to: [correo.para], subject: correo.asunto, html: correo.html, text: correo.texto,
  })
  if (error) throw new ErrorCorreo('FALLO', `Fallo el envío de Resend: ${error.message}`)
}
