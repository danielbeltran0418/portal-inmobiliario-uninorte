'use client'

import { useCallback, useEffect, useRef } from 'react'
import { useRouter } from 'next/navigation'
import type { TipoEvento } from '@/lib/tiempo-real/eventos'
import { useEventosEnVivo, type EventoEnVivo } from './use-eventos-en-vivo'

/** Varios eventos seguidos (p. ej. mensaje y estado) producen un solo refresco. */
const AGRUPAR_MS = 300

interface Propiedades {
  tipos: readonly TipoEvento[]
  /** Si se da, solo reacciona a eventos de este lead. */
  leadId?: string
}

/**
 * Vuelve a pedir la página al servidor (router.refresh) cuando llega un evento
 * que le interesa. El evento no trae datos: los trae el render del servidor,
 * con la sesión y la RLS del usuario.
 */
export function RefrescoEnVivo({ tipos, leadId }: Propiedades) {
  const router = useRouter()
  const pendiente = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)

  const alEvento = useCallback((evento: EventoEnVivo) => {
    if (!tipos.includes(evento.tipo)) return
    if (leadId && evento.datos.leadId !== leadId) return
    clearTimeout(pendiente.current)
    pendiente.current = setTimeout(() => router.refresh(), AGRUPAR_MS)
  }, [tipos, leadId, router])

  useEffect(() => () => clearTimeout(pendiente.current), [])

  const estado = useEventosEnVivo(alEvento)
  if (estado !== 'en_vivo') return null
  return (
    <p className="flex items-center gap-1.5 text-xs text-tinta-suave" role="status">
      <span aria-hidden className="inline-block size-2 rounded-full bg-exito" />
      Actualización en vivo
    </p>
  )
}
