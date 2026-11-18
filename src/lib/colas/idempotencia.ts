import 'server-only'
import { crearClienteAdmin } from '@/lib/supabase/cliente-admin'
import type { NombreTarea } from './contratos'

/**
 * Lectura y escritura de public.tareas_procesadas. Solo la usan los workers:
 * es una operación del sistema, sin datos de usuario, por eso va con el cliente
 * admin (la tabla no tiene políticas y authenticated no tiene privilegios).
 */

export async function tareaYaProcesada(tarea: NombreTarea, id: string): Promise<boolean> {
  const { data, error } = await crearClienteAdmin()
    .from('tareas_procesadas')
    .select('id')
    .eq('tarea', tarea)
    .eq('id', id)
    .maybeSingle()
  if (error) throw new Error('No se pudo consultar tareas_procesadas')
  return data !== null
}

export async function marcarTareaProcesada(tarea: NombreTarea, id: string): Promise<void> {
  const { error } = await crearClienteAdmin()
    .from('tareas_procesadas')
    .upsert({ tarea, id }, { onConflict: 'tarea,id', ignoreDuplicates: true })
  if (error) throw new Error('No se pudo registrar en tareas_procesadas')
}
