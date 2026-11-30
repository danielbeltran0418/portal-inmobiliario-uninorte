import { CalendarClock } from 'lucide-react'
import { formatearFechaHora } from '@/lib/fechas/formato'
import { BotonQuitarPropuesta } from '@/components/citas/boton-quitar-propuesta'

/**
 * Visita que propuso el asistente y que todavía no confirma el propietario.
 * Antes solo se veía como una etiqueta dentro del chat, que arranca cerrado:
 * el comprador no sabía que tenía una visita pendiente.
 */
export function AvisoVisitaPendiente(
  { franja, conversacionId, ahora = new Date() }: { franja: string; conversacionId: string; ahora?: Date },
) {
  const vencida = new Date(franja).getTime() <= ahora.getTime()
  return (
    <div
      role="status"
      data-testid="visita-pendiente"
      className="mt-4 flex items-start gap-3 rounded-xl border border-aviso/30 bg-aviso-suave p-4"
    >
      <CalendarClock aria-hidden="true" className="mt-0.5 h-5 w-5 shrink-0 text-aviso" strokeWidth={1.75} />
      <div className="min-w-0 flex-1">
        <p className="font-medium text-tinta">
          Visita solicitada: <span className="cifra">{formatearFechaHora(franja)}</span>
        </p>
        <p className="mt-1 text-sm text-tinta-suave">
          {vencida
            ? 'Esta hora ya pasó y el propietario no la confirmó. Puedes quitarla y pedir otra al asistente.'
            : 'Estás esperando que el propietario la confirme. Te avisaremos aquí cuando lo haga.'}
        </p>
        <div className="mt-3">
          <BotonQuitarPropuesta
            conversacionId={conversacionId}
            parte="comprador"
            etiqueta={vencida ? 'Quitar' : 'Retirar solicitud'}
          />
        </div>
      </div>
    </div>
  )
}
