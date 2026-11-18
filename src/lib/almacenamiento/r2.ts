import 'server-only'
import {
  DeleteObjectsCommand,
  GetObjectCommand,
  HeadObjectCommand,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3'
import { getSignedUrl } from '@aws-sdk/s3-request-presigner'
import { ErrorAlmacen, esRutaValida, type AlmacenObjetos } from './tipos'

export interface ConfigR2 {
  accountId: string
  accessKeyId: string
  secretAccessKey: string
  bucket: string
  endpoint?: string
}

/** Límite de claves por petición DeleteObjects de S3/R2. */
const TAMANO_LOTE_BORRADO = 1000
const CACHE_CONTROL_OBJETOS = 'private, max-age=31536000, immutable'
const CODIGOS_NO_EXISTE = new Set(['NotFound', 'NoSuchKey'])
const ESTADO_NO_ENCONTRADO = 404

function leerVariable(nombre: string): string | undefined {
  const valor = process.env[nombre]?.trim()
  return valor ? valor : undefined
}

function configDesdeEntorno(): ConfigR2 {
  const accountId = leerVariable('R2_ACCOUNT_ID')
  const accessKeyId = leerVariable('R2_ACCESS_KEY_ID')
  const secretAccessKey = leerVariable('R2_SECRET_ACCESS_KEY')
  const bucket = leerVariable('R2_BUCKET')

  if (!accountId || !accessKeyId || !secretAccessKey || !bucket) {
    const faltan = [
      ['R2_ACCOUNT_ID', accountId],
      ['R2_ACCESS_KEY_ID', accessKeyId],
      ['R2_SECRET_ACCESS_KEY', secretAccessKey],
      ['R2_BUCKET', bucket],
    ]
      .filter(([, valor]) => !valor)
      .map(([nombre]) => nombre)
    // Solo nombres de variables: nunca valores, para no filtrar credenciales.
    throw new ErrorAlmacen(
      'SIN_CONFIGURAR',
      `Faltan variables de entorno de R2: ${faltan.join(', ')}`,
    )
  }

  return {
    accountId,
    accessKeyId,
    secretAccessKey,
    bucket,
    endpoint: leerVariable('R2_ENDPOINT'),
  }
}

function crearCliente(config: ConfigR2): S3Client {
  return new S3Client({
    region: 'auto',
    endpoint: config.endpoint || `https://${config.accountId}.r2.cloudflarestorage.com`,
    forcePathStyle: true,
    // Las versiones recientes del SDK añaden checksums CRC32 a cada petición y a
    // las URLs firmadas; Cloudflare recomienda enviarlos solo cuando S3 los exige,
    // porque R2 no acepta todos los algoritmos.
    requestChecksumCalculation: 'WHEN_REQUIRED',
    responseChecksumValidation: 'WHEN_REQUIRED',
    credentials: {
      accessKeyId: config.accessKeyId,
      secretAccessKey: config.secretAccessKey,
    },
  })
}

function validarRuta(ruta: string): void {
  if (!esRutaValida(ruta)) {
    throw new ErrorAlmacen('FALLO', 'Ruta de objeto inválida')
  }
}

function esNoExiste(error: unknown): boolean {
  const { name, $metadata } = (error ?? {}) as {
    name?: string
    $metadata?: { httpStatusCode?: number }
  }
  return (
    (name !== undefined && CODIGOS_NO_EXISTE.has(name)) ||
    $metadata?.httpStatusCode === ESTADO_NO_ENCONTRADO
  )
}

function trocear<T>(elementos: T[], tamano: number): T[][] {
  const lotes: T[][] = []
  for (let i = 0; i < elementos.length; i += tamano) {
    lotes.push(elementos.slice(i, i + tamano))
  }
  return lotes
}

/**
 * Almacén de objetos sobre Cloudflare R2 (API compatible con S3).
 * Sin `config` lee las variables R2_* del entorno.
 */
export function crearAlmacenR2(config: ConfigR2 = configDesdeEntorno()): AlmacenObjetos {
  const cliente = crearCliente(config)
  const bucket = config.bucket

  return {
    async subir(ruta, contenido, tipoContenido) {
      validarRuta(ruta)
      try {
        await cliente.send(
          new PutObjectCommand({
            Bucket: bucket,
            Key: ruta,
            Body: contenido,
            ContentType: tipoContenido,
            CacheControl: CACHE_CONTROL_OBJETOS,
          }),
        )
      } catch (error) {
        throw new ErrorAlmacen('FALLO', 'No se pudo subir el objeto', { cause: error })
      }
    },

    async borrar(rutas) {
      const validas = rutas.filter(esRutaValida)
      const borradas: string[] = []
      try {
        for (const lote of trocear(validas, TAMANO_LOTE_BORRADO)) {
          const respuesta = await cliente.send(
            new DeleteObjectsCommand({
              Bucket: bucket,
              Delete: {
                Objects: lote.map((Key) => ({ Key })),
                Quiet: false,
              },
            }),
          )
          // Solo se cuentan las claves confirmadas en Deleted; los errores por objeto se excluyen.
          for (const entrada of respuesta.Deleted ?? []) {
            if (entrada.Key) borradas.push(entrada.Key)
          }
        }
      } catch {
        // Fallo de la petición: se devuelve lo confirmado hasta ahora y la cola reintenta el resto.
        // No se registra el error porque podría contener datos de la petición.
        return borradas
      }
      return borradas
    },

    async existe(ruta) {
      validarRuta(ruta)
      try {
        await cliente.send(new HeadObjectCommand({ Bucket: bucket, Key: ruta }))
        return true
      } catch (error) {
        if (esNoExiste(error)) return false
        throw new ErrorAlmacen('FALLO', 'No se pudo comprobar el objeto', { cause: error })
      }
    },

    async firmarLectura(ruta, segundos) {
      validarRuta(ruta)
      try {
        return await getSignedUrl(
          cliente,
          new GetObjectCommand({ Bucket: bucket, Key: ruta }),
          { expiresIn: segundos },
        )
      } catch (error) {
        throw new ErrorAlmacen('FALLO', 'No se pudo firmar la URL de lectura', { cause: error })
      }
    },
  }
}
