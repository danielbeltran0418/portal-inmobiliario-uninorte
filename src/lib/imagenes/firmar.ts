import 'server-only'
import { crearClienteServidor } from '@/lib/supabase/cliente-servidor'
import { obtenerAlmacen } from '@/lib/almacenamiento'

/** Una hora. Se firma al renderizar; una recarga renueva. */
const SEGUNDOS_DE_VIGENCIA = 3600

/**
 * Firma URLs de lectura de fotos en Cloudflare R2.
 *
 * El bucket es privado: NUNCA construir una URL pública.
 *
 * Autorización. Antes la daba la RLS de storage.objects: un vendedor que firmaba
 * una ruta ajena no recibía URL. R2 firma con credenciales del servidor y no sabe
 * nada de RLS, así que la misma garantía se da aquí: solo se firman las rutas que
 * el usuario de la sesión puede LEER en imagenes_propiedad (consulta con
 * crearClienteServidor(), sujeta a RLS). Una ruta que no aparece en esa lectura
 * se descarta en silencio. Ver tests/unit/firmar-imagenes.test.ts.
 */
export async function firmarImagenes(rutas: string[]): Promise<Map<string, string>> {
  const firmadas = new Map<string, string>()
  const unicas = [...new Set(rutas)]
  if (unicas.length === 0) return firmadas

  const supabase = await crearClienteServidor()
  const { data, error } = await supabase
    .from('imagenes_propiedad')
    .select('ruta_storage')
    .in('ruta_storage', unicas)
  if (error || !data) return firmadas

  const almacen = obtenerAlmacen()
  const autorizadas = new Set(data.map((fila) => fila.ruta_storage))
  await Promise.all(
    [...autorizadas].map(async (ruta) => {
      try {
        firmadas.set(ruta, await almacen.firmarLectura(ruta, SEGUNDOS_DE_VIGENCIA))
      } catch {
        // Sin URL: la interfaz ya muestra un hueco para la foto que no se pudo firmar.
      }
    }),
  )
  return firmadas
}
