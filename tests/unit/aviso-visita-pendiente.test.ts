import { describe, expect, it, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { createElement } from 'react'

vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn() }) }))
vi.mock('@/app/(vendedor)/panel/leads/acciones-ia', () => ({ rechazarCitaPropuesta: vi.fn() }))
vi.mock('@/app/(comprador)/mi-cuenta/solicitudes/acciones-ia', () => ({ retirarSolicitudVisita: vi.fn() }))

const { AvisoVisitaPendiente } = await import('@/components/mi-cuenta/aviso-visita-pendiente')

// La visita que propone el asistente queda esperando al vendedor. Antes el
// comprador solo lo veía como una etiqueta dentro del chat, que arranca
// cerrado: no sabía que tenía una visita pendiente. Y no la podía quitar,
// ni siquiera cuando la hora ya había pasado.

const FRANJA = '2026-11-27T13:00:00+00:00' // 8:00 a. m. en Bogotá

describe('AvisoVisitaPendiente', () => {
  it('muestra la fecha en hora de Colombia, que falta la confirmación y el botón para retirarla', () => {
    const html = renderToStaticMarkup(
      createElement(AvisoVisitaPendiente, { franja: FRANJA, conversacionId: 'c-1', ahora: new Date('2026-11-26T12:00:00Z') }),
    )
    expect(html).toContain('data-testid="visita-pendiente"')
    expect(html).toMatch(/viernes, 27 de noviembre, 8:00/)
    expect(html).toMatch(/esperando que el propietario la confirme/)
    expect(html).toMatch(/role="status"/)
    expect(html).toContain('data-testid="boton-quitar-propuesta"')
    expect(html).toContain('Retirar solicitud')
  })

  it('si la hora ya pasó lo dice y ofrece quitarla (positivo arriba: vigente dice "esperando")', () => {
    const html = renderToStaticMarkup(
      createElement(AvisoVisitaPendiente, { franja: FRANJA, conversacionId: 'c-1', ahora: new Date('2026-11-29T12:00:00Z') }),
    )
    expect(html).toMatch(/ya pasó y el propietario no la confirmó/)
    expect(html).not.toMatch(/esperando que el propietario/)
    expect(html).toContain('>Quitar<')
  })
})
