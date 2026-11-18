import 'server-only'
import type { IncomingMessage } from 'node:http'
import { WebSocketServer, type WebSocket } from 'ws'
import { INTERVALO_LATIDO_MS, SUBPROTOCOLO, type Evento } from './eventos'
import { verificarTicket } from './ticket'

/**
 * Servidor WebSocket del portal. Solo empuja eventos al navegador: lo que el
 * cliente envíe se ignora.
 *
 * Handshake (todo antes de aceptar la conexión):
 *   1. Origin debe estar en la lista permitida: un sitio ajeno no puede abrir
 *      una conexión en nombre del usuario (cross-site WebSocket hijacking).
 *   2. Sec-WebSocket-Protocol trae 'portal.v1' y el ticket JWT; el ticket se
 *      verifica y da el id del usuario. Sin ticket válido: 401.
 *
 * Keep-alive: cada INTERVALO_LATIDO_MS se manda un ping de protocolo a cada
 * conexión; la que no respondió con pong al ping anterior se cierra
 * (terminate). Además se manda un mensaje {tipo:'latido'}, porque el navegador
 * no ve los ping y lo usa para detectar una conexión muerta y reconectar.
 *
 * Duración máxima: una conexión se cierra a la hora (1000 + reconexión con
 * ticket nuevo), para que una sesión cerrada no siga recibiendo avisos.
 */

export interface OpcionesServidor {
  puerto: number
  host?: string
  secreto: string
  origenesPermitidos: readonly string[]
  intervaloLatidoMs?: number
  duracionMaximaMs?: number
  maximoConexionesPorUsuario?: number
  registrar?: (evento: string, detalle?: Record<string, string | number>) => void
}

export interface ServidorTiempoReal {
  /** Entrega el evento a las conexiones abiertas de sus destinatarios. Devuelve cuántas. */
  difundir: (evento: Evento) => number
  conexiones: () => number
  puerto: () => number
  cerrar: () => Promise<void>
}

const CIERRE_POLITICA = 1008
const CIERRE_SALIDA = 1001
const CIERRE_RENOVAR = 4000
/** Lo que el cliente pueda mandar se descarta: el tope corta abusos de memoria. */
const MAXIMO_BYTES_ENTRANTES = 1024

interface Conexion extends WebSocket {
  usuarioId: string
  viva: boolean
}

type PeticionAutenticada = IncomingMessage & { usuarioId?: string }

export function leerSubprotocolos(cabecera: string | string[] | undefined): string[] {
  const texto = Array.isArray(cabecera) ? cabecera.join(',') : (cabecera ?? '')
  return texto.split(',').map((p) => p.trim()).filter(Boolean)
}

export function crearServidorTiempoReal(o: OpcionesServidor): Promise<ServidorTiempoReal> {
  const intervalo = o.intervaloLatidoMs ?? INTERVALO_LATIDO_MS
  const duracionMaxima = o.duracionMaximaMs ?? 60 * 60 * 1000
  const maximoPorUsuario = o.maximoConexionesPorUsuario ?? 10
  const origenes = new Set(o.origenesPermitidos)
  const porUsuario = new Map<string, Set<Conexion>>()

  const wss = new WebSocketServer({
    port: o.puerto,
    host: o.host ?? '127.0.0.1',
    maxPayload: MAXIMO_BYTES_ENTRANTES,
    handleProtocols: (protocolos) => (protocolos.has(SUBPROTOCOLO) ? SUBPROTOCOLO : false),
    verifyClient: (info, responder) => {
      const origen = info.origin ?? info.req.headers.origin
      if (!origen || !origenes.has(origen)) {
        o.registrar?.('rechazo_origen')
        return responder(false, 403, 'Origen no permitido')
      }
      const protocolos = leerSubprotocolos(info.req.headers['sec-websocket-protocol'])
      const ticket = protocolos.find((p) => p !== SUBPROTOCOLO)
      if (!protocolos.includes(SUBPROTOCOLO) || !ticket) {
        o.registrar?.('rechazo_sin_ticket')
        return responder(false, 401, 'Falta el ticket')
      }
      verificarTicket(ticket, o.secreto)
        .then((usuarioId) => {
          if ((porUsuario.get(usuarioId)?.size ?? 0) >= maximoPorUsuario) {
            o.registrar?.('rechazo_demasiadas_conexiones')
            return responder(false, 429, 'Demasiadas conexiones')
          }
          ;(info.req as PeticionAutenticada).usuarioId = usuarioId
          responder(true)
        })
        .catch(() => {
          o.registrar?.('rechazo_ticket')
          responder(false, 401, 'Ticket inválido')
        })
    },
  })

  wss.on('connection', (socket, req: PeticionAutenticada) => {
    const conexion = socket as Conexion
    const usuarioId = req.usuarioId
    if (!usuarioId) return conexion.close(CIERRE_POLITICA)
    conexion.usuarioId = usuarioId
    conexion.viva = true

    const propias = porUsuario.get(usuarioId) ?? new Set<Conexion>()
    propias.add(conexion)
    porUsuario.set(usuarioId, propias)

    const renovar = setTimeout(() => conexion.close(CIERRE_RENOVAR, 'Renovar ticket'), duracionMaxima)
    conexion.on('pong', () => { conexion.viva = true })
    conexion.on('message', () => undefined)
    conexion.on('error', () => undefined)
    conexion.on('close', () => {
      clearTimeout(renovar)
      propias.delete(conexion)
      if (propias.size === 0) porUsuario.delete(usuarioId)
    })
    o.registrar?.('conexion')
  })

  const latido = setInterval(() => {
    for (const socket of wss.clients) {
      const conexion = socket as Conexion
      if (!conexion.viva) {
        o.registrar?.('sin_pong')
        conexion.terminate()
        continue
      }
      conexion.viva = false
      conexion.ping()
      conexion.send(JSON.stringify({ tipo: 'latido' }))
    }
  }, intervalo)

  const servidor: ServidorTiempoReal = {
    difundir(evento) {
      const mensaje = JSON.stringify({ tipo: evento.tipo, datos: evento.datos })
      let entregados = 0
      for (const usuarioId of new Set(evento.destinatarios)) {
        for (const conexion of porUsuario.get(usuarioId) ?? []) {
          if (conexion.readyState === conexion.OPEN) {
            conexion.send(mensaje)
            entregados += 1
          }
        }
      }
      return entregados
    },
    conexiones: () => wss.clients.size,
    puerto: () => {
      const direccion = wss.address()
      return typeof direccion === 'object' && direccion ? direccion.port : o.puerto
    },
    cerrar: () => new Promise<void>((resolver) => {
      clearInterval(latido)
      for (const socket of wss.clients) socket.close(CIERRE_SALIDA)
      wss.close(() => resolver())
    }),
  }

  return new Promise((resolver, rechazar) => {
    wss.once('listening', () => resolver(servidor))
    wss.once('error', rechazar)
  })
}
