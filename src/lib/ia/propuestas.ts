import 'server-only';
import { crearClienteAdmin } from '@/lib/supabase/cliente-admin';

export type ParteDePropuesta = 'vendedor' | 'comprador';

/**
 * Quita una visita que propuso el asistente y nadie confirmó: la conversación
 * vuelve a 'activa' sin franja. La usan el vendedor (rechazar o quitar una
 * vencida) y el comprador (retirar su solicitud), siempre DESPUÉS de verificar
 * su sesión y su rol en la server action.
 *
 * Va con el cliente admin porque conversaciones_ia no admite UPDATE de
 * authenticated; la pertenencia la exige el propio filtro (vendedor_id o
 * comprador_id = quien lo pide) junto con el estado, así que una conversación
 * ajena o ya confirmada no cambia. Cero filas es fallo, nunca "quitada".
 */
export async function descartarPropuesta(
  conversacionId: string,
  parte: ParteDePropuesta,
  usuarioId: string
): Promise<boolean> {
  const admin = crearClienteAdmin();
  const columna = parte === 'vendedor' ? 'vendedor_id' : 'comprador_id';

  const { data, error } = await admin
    .from('conversaciones_ia')
    .update({ estado_conversacion: 'activa', franja_propuesta: null })
    .eq('id', conversacionId)
    .eq(columna, usuarioId)
    .eq('estado_conversacion', 'cita_propuesta')
    .select('id');

  if (error) {
    console.error('[IA] Error al descartar la propuesta de visita:', error.code);
    return false;
  }
  if (!data || data.length === 0) return false;

  await admin.rpc('registrar_evento_auditoria', {
    p_accion: parte === 'vendedor' ? 'ia_cita_propuesta_rechazada' : 'ia_cita_propuesta_retirada',
    p_entidad: 'conversaciones_ia',
    p_entidad_id: conversacionId,
    p_actor_id: usuarioId,
    p_metadatos: {},
    p_ip: null,
  });
  return true;
}
