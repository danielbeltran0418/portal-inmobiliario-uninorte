'use client'

import { useState, useTransition } from 'react'
import { useRouter } from 'next/navigation'
import { rechazarCitaPropuesta } from '@/app/(vendedor)/panel/leads/acciones-ia'
import { retirarSolicitudVisita } from '@/app/(comprador)/mi-cuenta/solicitudes/acciones-ia'

interface Props {
  conversacionId: string
  /** Quién la quita: el vendedor la rechaza y el comprador la retira. */
  parte: 'vendedor' | 'comprador'
  etiqueta: string
}

/** Quita una visita propuesta por el asistente que nadie confirmó. */
export function BotonQuitarPropuesta({ conversacionId, parte, etiqueta }: Props) {
  const router = useRouter()
  const [isPending, startTransition] = useTransition()
  const [error, setError] = useState<string | null>(null)

  function quitar() {
    setError(null)
    startTransition(async () => {
      const res = parte === 'vendedor'
        ? await rechazarCitaPropuesta(conversacionId)
        : await retirarSolicitudVisita(conversacionId)
      if (res.ok) router.refresh()
      else setError(res.error ?? 'No se pudo quitar la visita.')
    })
  }

  return (
    <div className="inline-flex flex-col gap-1">
      <button
        type="button"
        onClick={quitar}
        disabled={isPending}
        aria-busy={isPending}
        data-testid="boton-quitar-propuesta"
        className="inline-flex items-center justify-center rounded-md border border-linea px-3 py-1.5 text-xs font-semibold text-tinta hover:bg-fondo disabled:opacity-50"
      >
        {isPending ? 'Quitando...' : etiqueta}
      </button>
      {error && <span className="text-xs text-peligro" role="alert">{error}</span>}
    </div>
  )
}
