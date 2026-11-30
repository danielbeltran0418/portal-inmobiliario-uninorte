import { describe, expect, it } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { createElement } from 'react'
import { AvisoVisitaPendiente } from '@/components/mi-cuenta/aviso-visita-pendiente'

// La visita que propone el asistente queda esperando al vendedor. Antes el
// comprador solo lo veía como una etiqueta dentro del chat, que arranca
// cerrado: no sabía que tenía una visita pendiente.

describe('AvisoVisitaPendiente', () => {
  it('muestra la fecha en hora de Colombia y que falta la confirmación del propietario', () => {
    // 13:00 UTC = 8:00 a. m. en Bogotá.
    const html = renderToStaticMarkup(createElement(AvisoVisitaPendiente, { franja: '2026-11-27T13:00:00+00:00' }))
    expect(html).toContain('data-testid="visita-pendiente"')
    expect(html).toMatch(/viernes, 27 de noviembre, 8:00/)
    expect(html).toMatch(/esperando que el propietario la confirme/)
    expect(html).toMatch(/role="status"/)
  })
})
