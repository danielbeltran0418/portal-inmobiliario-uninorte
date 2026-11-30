/**
 * Contrato del almacenamiento de objetos (fotos de propiedades).
 *
 * La implementación real es Cloudflare R2 (./r2.ts) por su API compatible con S3.
 * Las pruebas usan ./memoria.ts. El resto del código depende SOLO de esta interfaz.
 *
 * Seguridad: el bucket es privado y este módulo firma con credenciales del
 * servidor, sin RLS de por medio. Por eso NINGUNA función de aquí decide si
 * alguien puede ver o borrar un archivo: quien la llama debe haber obtenido la
 * ruta desde una consulta que ya filtró por dueño o por estado publicado
 * (ver src/lib/imagenes/firmar.ts y src/app/imagen/[id]/route.ts).
 */

export type CodigoErrorAlmacen =
  /** El objeto no existe. Una ruta pública responde 404, no 503. */
  | 'NO_EXISTE'
  /** Falla de red, credenciales o del servicio. Se puede reintentar. */
  | 'FALLO'
  /** Faltan variables de entorno de R2. */
  | 'SIN_CONFIGURAR'

export class ErrorAlmacen extends Error {
  constructor(
    public readonly codigo: CodigoErrorAlmacen,
    mensaje: string,
    options?: { cause?: unknown },
  ) {
    super(mensaje, options)
    this.name = 'ErrorAlmacen'
  }
}

export interface AlmacenObjetos {
  /** Sube (o reemplaza) un objeto. Lanza ErrorAlmacen('FALLO') si no se pudo. */
  subir(ruta: string, contenido: Uint8Array, tipoContenido: string): Promise<void>

  /**
   * Borra varios objetos. Devuelve las rutas que quedaron borradas (incluidas las
   * que ya no existían: borrar algo ausente es éxito). Nunca lanza por un objeto
   * individual; si falla la petición entera devuelve [] para que la cola de
   * limpieza lo reintente.
   */
  borrar(rutas: string[]): Promise<string[]>

  /** true si el objeto existe. Lanza ErrorAlmacen('FALLO') si no se pudo saber. */
  existe(ruta: string): Promise<boolean>

  /**
   * URL firmada de lectura (GET) con vigencia en segundos. No comprueba que el
   * objeto exista: para eso está existe().
   */
  firmarLectura(ruta: string, segundos: number): Promise<string>
}

/** Rutas: `<vendedor_uuid>/<propiedad_uuid>/<uuid>.webp`. Rechaza `..`, `//` y rutas absolutas. */
export const PATRON_RUTA_OBJETO =
  /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}\/[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}\/[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}\.webp$/i

export function esRutaValida(ruta: string): boolean {
  return PATRON_RUTA_OBJETO.test(ruta)
}
