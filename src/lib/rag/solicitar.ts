import 'server-only'
import { publicarTarea } from '@/lib/colas/publicador'

/**
 * Pide al worker que (re)indexe una propiedad tras un cambio. NUNCA lanza y no
 * indexa en línea si el broker falla: calcular embeddings no debe frenar al
 * vendedor, y `npm run ia:indexar` repone lo que se haya perdido. El worker
 * decide: indexa si está publicada, la retira del índice si no, y no hace nada
 * si el texto no cambió.
 */
export async function solicitarIndexado(propiedadId: string): Promise<void> {
  try {
    await publicarTarea('propiedad.indexar', { propiedadId })
  } catch {
    console.warn('[RAG] No se pudo encolar propiedad.indexar; se repone con npm run ia:indexar.')
  }
}
