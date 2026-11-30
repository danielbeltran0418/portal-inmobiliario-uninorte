'use client'

import { useEffect, useRef, useState } from 'react'
import {
  SILENCIO_MAXIMO_MS, SUBPROTOCOLO, esquemaMensajeCliente, type MensajeCliente,
} from '@/lib/tiempo-real/eventos'
import { esperaReconexion } from './reconexion'

export type EstadoConexion = 'conectando' | 'en_vivo' | 'reconectando' | 'inactivo'
export type EventoEnVivo = Exclude<MensajeCliente, { tipo: 'latido' }>

interface RespuestaTicket { ticket: string; url: string }

async function pedirTicket(): Promise<RespuestaTicket | 'sin_sesion' | null> {
  try {
    const res = await fetch('/api/tiempo-real/ticket', { cache: 'no-store', credentials: 'same-origin' })
    if (res.status === 401) return 'sin_sesion'
    if (!res.ok) return null
    return (await res.json()) as RespuestaTicket
  } catch {
    return null
  }
}

/**
 * Mantiene abierta la conexión al servidor de tiempo real y llama a `alEvento`
 * con cada evento. Reconecta sola con espera exponencial y jitter, y da la
 * conexión por muerta si pasa SILENCIO_MAXIMO_MS sin recibir nada (el servidor
 * manda un latido cada 30 s). Sin sesión, se queda inactiva.
 */
export function useEventosEnVivo(alEvento: (evento: EventoEnVivo) => void): EstadoConexion {
  const [estado, setEstado] = useState<EstadoConexion>('conectando')
  const alEventoRef = useRef(alEvento)
  useEffect(() => { alEventoRef.current = alEvento }, [alEvento])

  useEffect(() => {
    let cancelado = false
    let socket: WebSocket | null = null
    let intento = 0
    let temporizadorReconexion: ReturnType<typeof setTimeout> | undefined
    let vigilante: ReturnType<typeof setTimeout> | undefined

    const vigilar = () => {
      clearTimeout(vigilante)
      vigilante = setTimeout(() => socket?.close(), SILENCIO_MAXIMO_MS)
    }

    const programarReconexion = () => {
      if (cancelado) return
      intento += 1
      setEstado('reconectando')
      temporizadorReconexion = setTimeout(conectar, esperaReconexion(intento))
    }

    async function conectar() {
      if (cancelado) return
      const respuesta = await pedirTicket()
      if (cancelado) return
      if (respuesta === 'sin_sesion') return setEstado('inactivo')
      if (!respuesta) return programarReconexion()

      const ws = new WebSocket(respuesta.url, [SUBPROTOCOLO, respuesta.ticket])
      socket = ws
      ws.onopen = () => {
        intento = 0
        setEstado('en_vivo')
        vigilar()
      }
      ws.onmessage = (e) => {
        vigilar()
        let crudo: unknown
        try { crudo = JSON.parse(String(e.data)) } catch { return }
        const mensaje = esquemaMensajeCliente.safeParse(crudo)
        if (mensaje.success && mensaje.data.tipo !== 'latido') alEventoRef.current(mensaje.data)
      }
      ws.onclose = () => {
        clearTimeout(vigilante)
        if (socket === ws) socket = null
        programarReconexion()
      }
    }

    void conectar()
    return () => {
      cancelado = true
      clearTimeout(temporizadorReconexion)
      clearTimeout(vigilante)
      socket?.close(1000)
    }
  }, [])

  return estado
}
