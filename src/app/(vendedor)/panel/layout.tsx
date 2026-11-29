import type { ReactNode } from 'react'
import { sesionActual } from '@/lib/auth/sesion'
import { crearClienteServidor } from '@/lib/supabase/cliente-servidor'
import { listarCitasPropuestas } from '@/lib/ia/consultas'
import { NavegacionVendedor } from '@/components/panel/navegacion-vendedor'

/**
 * Marco del panel del vendedor: el menú de secciones encima de cada página.
 * Visitas lleva el número de propuestas del asistente por confirmar, leídas con
 * la sesión del vendedor (RLS). Cada página sigue verificando sesión y rol.
 */
export default async function LayoutPanel({ children }: { children: ReactNode }) {
  const sesion = await sesionActual()
  let pendientes = 0
  if (sesion.idUsuario) {
    const supabase = await crearClienteServidor()
    pendientes = (await listarCitasPropuestas(supabase, sesion.idUsuario)).filter((p) => !p.vencida).length
  }

  return (
    <>
      {sesion.idUsuario && (
        <div className="mx-auto w-full max-w-6xl px-4 pt-6 sm:px-6">
          <NavegacionVendedor pendientes={pendientes} />
        </div>
      )}
      {children}
    </>
  )
}
