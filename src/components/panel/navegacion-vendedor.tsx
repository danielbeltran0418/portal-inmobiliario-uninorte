'use client'

import Link from 'next/link'
import { usePathname } from 'next/navigation'

/**
 * Menú del panel del vendedor, con el mismo diseño de pastillas que el del
 * comprador. Antes el panel no tenía menú: las visitas que proponía el
 * asistente solo se veían desde "Accesos rápidos" en el inicio y el vendedor no
 * las encontraba. Visitas lleva el número de propuestas por confirmar.
 */
const ENLACES = [
  { ruta: '/panel', label: 'Resumen', exacta: true },
  { ruta: '/panel/leads', label: 'Mensajes', exacta: false },
  { ruta: '/panel/citas', label: 'Visitas', exacta: false },
  { ruta: '/panel/disponibilidad', label: 'Disponibilidad', exacta: false },
] as const

export function NavegacionVendedor({ pendientes }: { pendientes: number }) {
  const pathname = usePathname()

  return (
    <nav
      aria-label="Secciones del panel"
      className="-mx-1 mb-2 flex items-center gap-1 overflow-x-auto border-b border-linea px-1 pb-4 text-sm font-medium"
    >
      {ENLACES.map((item) => {
        const activo = item.exacta ? pathname === item.ruta : pathname === item.ruta || pathname.startsWith(`${item.ruta}/`)
        const conContador = item.ruta === '/panel/citas' && pendientes > 0
        return (
          <Link
            key={item.ruta}
            href={item.ruta}
            aria-current={activo ? 'page' : undefined}
            className={`inline-flex items-center gap-2 whitespace-nowrap rounded-lg px-3.5 py-2 transition-colors ${
              activo ? 'bg-marca-suave font-semibold text-marca' : 'text-tinta-suave hover:bg-superficie-alt hover:text-tinta'
            }`}
          >
            {item.label}
            {conContador && (
              <span
                data-testid="pendientes-visitas"
                className="rounded-full bg-aviso-suave px-2 py-0.5 text-xs font-semibold text-aviso"
              >
                <span aria-hidden="true">{pendientes}</span>
                <span className="sr-only">{pendientes} visitas por confirmar</span>
              </span>
            )}
          </Link>
        )
      })}
    </nav>
  )
}
