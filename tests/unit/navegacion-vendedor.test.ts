import { describe, expect, it, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { createElement } from 'react'

// El panel del vendedor no tenía menú: las visitas propuestas por el asistente
// solo se veían entrando a "Accesos rápidos → Visitas" desde el inicio, y el
// vendedor no las encontraba.
const ruta = { actual: '/panel/leads' }
vi.mock('next/navigation', () => ({ usePathname: () => ruta.actual }))

const { NavegacionVendedor } = await import('@/components/panel/navegacion-vendedor')

const pintar = (pendientes: number, actual = '/panel/leads') => {
  ruta.actual = actual
  return renderToStaticMarkup(createElement(NavegacionVendedor, { pendientes }))
}

describe('NavegacionVendedor', () => {
  it('enlaza las cuatro secciones del panel, con Visitas entre ellas', () => {
    const html = pintar(0)
    for (const href of ['/panel', '/panel/leads', '/panel/citas', '/panel/disponibilidad']) {
      expect(html).toContain(`href="${href}"`)
    }
    expect(html).toContain('Visitas')
    expect(html).toMatch(/aria-label="Secciones del panel"/)
  })

  it('con propuestas pendientes muestra el número en Visitas, con texto para lectores de pantalla', () => {
    const html = pintar(2)
    expect(html).toContain('data-testid="pendientes-visitas"')
    expect(html).toMatch(/>2</)
    expect(html).toContain('2 visitas por confirmar')
  })

  it('sin propuestas no muestra contador (caso negativo)', () => {
    expect(pintar(0)).not.toContain('data-testid="pendientes-visitas"')
  })

  /** La etiqueta <a> del enlace a `href`, para mirar sus atributos sin depender del orden. */
  const enlace = (html: string, href: string) => (html.match(/<a [^>]*>/g) ?? []).find((a) => a.includes(`href="${href}"`)) ?? ''

  it('marca la sección actual; /panel solo cuando es exactamente el inicio', () => {
    const enCitas = pintar(0, '/panel/citas/abc/mover')
    expect(enlace(enCitas, '/panel/citas')).toContain('aria-current="page"')
    expect(enlace(enCitas, '/panel')).not.toContain('aria-current')
    expect(enlace(pintar(0, '/panel'), '/panel')).toContain('aria-current="page"')
  })
})
