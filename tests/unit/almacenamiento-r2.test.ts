import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest'

const { enviar, configCliente, firmarUrl } = vi.hoisted(() => ({
  enviar: vi.fn(),
  configCliente: vi.fn(),
  firmarUrl: vi.fn(),
}))

// src/lib/almacenamiento/r2.ts declara 'server-only', que solo resuelve dentro del bundler de Next.
vi.mock('server-only', () => ({}))

vi.mock('@aws-sdk/client-s3', () => {
  const comando = (tipo: string) =>
    class {
      readonly tipo = tipo
      constructor(readonly input: Record<string, unknown>) {}
    }
  return {
    S3Client: class {
      constructor(config: unknown) {
        configCliente(config)
      }
      send(instruccion: unknown) {
        return enviar(instruccion)
      }
    },
    PutObjectCommand: comando('Put'),
    GetObjectCommand: comando('Get'),
    HeadObjectCommand: comando('Head'),
    DeleteObjectsCommand: comando('DeleteObjects'),
  }
})

vi.mock('@aws-sdk/s3-request-presigner', () => ({
  getSignedUrl: firmarUrl,
}))

import { crearAlmacenR2 } from '@/lib/almacenamiento/r2'
import { ErrorAlmacen } from '@/lib/almacenamiento/tipos'

const VENDEDOR = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'
const PROPIEDAD = 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb'

/** Genera una ruta válida única a partir de un índice. */
function rutaValida(indice: number): string {
  const uuid = `${indice.toString(16).padStart(8, '0')}-0000-4000-8000-000000000000`
  return `${VENDEDOR}/${PROPIEDAD}/${uuid}.webp`
}

const CONFIG = {
  accountId: 'cuenta-de-prueba',
  accessKeyId: 'clave-acceso-prueba',
  secretAccessKey: 'secreto-prueba',
  bucket: 'bucket-prueba',
}

const VARIABLES_R2 = [
  'R2_ACCOUNT_ID',
  'R2_ACCESS_KEY_ID',
  'R2_SECRET_ACCESS_KEY',
  'R2_BUCKET',
  'R2_ENDPOINT',
]

let entornoOriginal: Record<string, string | undefined>

beforeEach(() => {
  entornoOriginal = Object.fromEntries(VARIABLES_R2.map((n) => [n, process.env[n]]))
  for (const nombre of VARIABLES_R2) delete process.env[nombre]
  enviar.mockReset()
  enviar.mockResolvedValue({})
  configCliente.mockReset()
  firmarUrl.mockReset()
})

afterEach(() => {
  for (const nombre of VARIABLES_R2) {
    const valor = entornoOriginal[nombre]
    if (valor === undefined) delete process.env[nombre]
    else process.env[nombre] = valor
  }
})

function errorConNombre(nombre: string, estado?: number): Error {
  return Object.assign(new Error(nombre), {
    name: nombre,
    $metadata: { httpStatusCode: estado },
  })
}

describe('crearAlmacenR2 - configuración', () => {
  it('lanza SIN_CONFIGURAR sin variables de entorno y nombra solo las que faltan', () => {
    // Arrange
    process.env.R2_BUCKET = 'bucket-real-no-debe-aparecer'

    // Act
    const intento = () => crearAlmacenR2()

    // Assert
    expect(intento).toThrow(ErrorAlmacen)
    try {
      intento()
    } catch (error) {
      expect((error as ErrorAlmacen).codigo).toBe('SIN_CONFIGURAR')
      expect(error).toHaveProperty(
        'message',
        'Faltan variables de entorno de R2: R2_ACCOUNT_ID, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY',
      )
      expect((error as Error).message).not.toContain('bucket-real-no-debe-aparecer')
    }
  })

  it('usa el endpoint por defecto de R2 con el accountId y forcePathStyle', () => {
    // Arrange
    // Act
    crearAlmacenR2(CONFIG)

    // Assert
    expect(configCliente).toHaveBeenCalledWith(
      expect.objectContaining({
        region: 'auto',
        endpoint: 'https://cuenta-de-prueba.r2.cloudflarestorage.com',
        forcePathStyle: true,
      }),
    )
  })

  it('respeta el endpoint explícito cuando se configura', () => {
    // Arrange
    // Act
    crearAlmacenR2({ ...CONFIG, endpoint: 'https://r2.local.test' })

    // Assert
    expect(configCliente).toHaveBeenCalledWith(
      expect.objectContaining({ endpoint: 'https://r2.local.test' }),
    )
  })

  it('lee las variables R2_* del entorno cuando no se pasa config', () => {
    // Arrange
    process.env.R2_ACCOUNT_ID = CONFIG.accountId
    process.env.R2_ACCESS_KEY_ID = CONFIG.accessKeyId
    process.env.R2_SECRET_ACCESS_KEY = CONFIG.secretAccessKey
    process.env.R2_BUCKET = CONFIG.bucket

    // Act
    crearAlmacenR2()

    // Assert
    expect(configCliente).toHaveBeenCalledWith(
      expect.objectContaining({
        endpoint: 'https://cuenta-de-prueba.r2.cloudflarestorage.com',
        credentials: { accessKeyId: CONFIG.accessKeyId, secretAccessKey: CONFIG.secretAccessKey },
      }),
    )
  })
})

describe('subir', () => {
  it('envía PutObject con tipo de contenido y caché inmutable', async () => {
    // Arrange
    const almacen = crearAlmacenR2(CONFIG)
    const ruta = rutaValida(1)
    const contenido = new Uint8Array([1, 2, 3])

    // Act
    await almacen.subir(ruta, contenido, 'image/webp')

    // Assert
    const instruccion = enviar.mock.calls[0][0]
    expect(instruccion.tipo).toBe('Put')
    expect(instruccion.input).toMatchObject({
      Bucket: 'bucket-prueba',
      Key: ruta,
      ContentType: 'image/webp',
      CacheControl: 'private, max-age=31536000, immutable',
    })
  })

  it('convierte un fallo de S3 en ErrorAlmacen FALLO con causa', async () => {
    // Arrange
    const almacen = crearAlmacenR2(CONFIG)
    const causa = new Error('red caída')
    enviar.mockRejectedValueOnce(causa)

    // Act
    const resultado = almacen.subir(rutaValida(1), new Uint8Array(), 'image/webp')

    // Assert
    await expect(resultado).rejects.toMatchObject({ codigo: 'FALLO', cause: causa })
    await expect(resultado).rejects.toBeInstanceOf(ErrorAlmacen)
  })
})

describe('existe', () => {
  it('devuelve true cuando HeadObject responde', async () => {
    // Arrange
    const almacen = crearAlmacenR2(CONFIG)

    // Act
    const existe = await almacen.existe(rutaValida(1))

    // Assert
    expect(existe).toBe(true)
  })

  it.each([
    ['NotFound', undefined],
    ['NoSuchKey', undefined],
    ['UnknownError', 404],
  ])('devuelve false cuando el error es %s (estado %s)', async (nombre, estado) => {
    // Arrange
    const almacen = crearAlmacenR2(CONFIG)
    enviar.mockRejectedValueOnce(errorConNombre(nombre, estado))

    // Act
    const existe = await almacen.existe(rutaValida(1))

    // Assert
    expect(existe).toBe(false)
  })

  it('lanza FALLO cuando el error no es de ausencia', async () => {
    // Arrange
    const almacen = crearAlmacenR2(CONFIG)
    enviar.mockRejectedValueOnce(errorConNombre('AccessDenied', 403))

    // Act
    const resultado = almacen.existe(rutaValida(1))

    // Assert
    await expect(resultado).rejects.toMatchObject({ codigo: 'FALLO' })
  })
})

describe('borrar', () => {
  it('devuelve [] sin llamar a S3 cuando no hay rutas', async () => {
    // Arrange
    const almacen = crearAlmacenR2(CONFIG)

    // Act
    const borradas = await almacen.borrar([])

    // Assert
    expect(borradas).toEqual([])
    expect(enviar).not.toHaveBeenCalled()
  })

  it('trocea en lotes de 1000 claves y devuelve las confirmadas de todos los lotes', async () => {
    // Arrange
    const almacen = crearAlmacenR2(CONFIG)
    const rutas = Array.from({ length: 1001 }, (_, i) => rutaValida(i + 1))
    enviar
      .mockResolvedValueOnce({ Deleted: rutas.slice(0, 1000).map((Key) => ({ Key })) })
      .mockResolvedValueOnce({ Deleted: [{ Key: rutas[1000] }] })

    // Act
    const borradas = await almacen.borrar(rutas)

    // Assert
    expect(enviar).toHaveBeenCalledTimes(2)
    expect(enviar.mock.calls[0][0].input.Delete.Objects).toHaveLength(1000)
    expect(enviar.mock.calls[0][0].input.Delete.Quiet).toBe(false)
    expect(enviar.mock.calls[1][0].input.Delete.Objects).toHaveLength(1)
    expect(borradas).toEqual(rutas)
  })

  it('excluye de la respuesta los objetos que S3 reporta con error', async () => {
    // Arrange
    const almacen = crearAlmacenR2(CONFIG)
    const ok = rutaValida(1)
    const fallida = rutaValida(2)
    enviar.mockResolvedValueOnce({
      Deleted: [{ Key: ok }],
      Errors: [{ Key: fallida, Code: 'AccessDenied' }],
    })

    // Act
    const borradas = await almacen.borrar([ok, fallida])

    // Assert
    expect(borradas).toEqual([ok])
  })

  it('devuelve [] cuando falla la petición entera sin lanzar', async () => {
    // Arrange
    const almacen = crearAlmacenR2(CONFIG)
    enviar.mockRejectedValueOnce(new Error('timeout'))

    // Act
    const resultado = await almacen.borrar([rutaValida(1), rutaValida(2)])

    // Assert
    expect(resultado).toEqual([])
  })

  it('ignora rutas inválidas sin enviarlas a S3 ni devolverlas', async () => {
    // Arrange
    const almacen = crearAlmacenR2(CONFIG)
    const valida = rutaValida(1)
    enviar.mockResolvedValueOnce({ Deleted: [{ Key: valida }] })

    // Act
    const borradas = await almacen.borrar(['../x', valida])

    // Assert
    expect(borradas).toEqual([valida])
    expect(enviar.mock.calls[0][0].input.Delete.Objects).toEqual([{ Key: valida }])
  })
})

describe('firmarLectura', () => {
  it('firma un GetObject con la vigencia indicada', async () => {
    // Arrange
    const almacen = crearAlmacenR2(CONFIG)
    firmarUrl.mockResolvedValueOnce('https://firmada.test/x')
    const ruta = rutaValida(1)

    // Act
    const url = await almacen.firmarLectura(ruta, 300)

    // Assert
    expect(url).toBe('https://firmada.test/x')
    const [, comando, opciones] = firmarUrl.mock.calls[0]
    expect(comando.tipo).toBe('Get')
    expect(comando.input).toEqual({ Bucket: 'bucket-prueba', Key: ruta })
    expect(opciones).toEqual({ expiresIn: 300 })
  })
})

describe('validación de rutas', () => {
  it.each(['../x', 'a/b.webp', `${VENDEDOR}//${PROPIEDAD}/x.webp`, `/${rutaValida(1)}`])(
    'rechaza la ruta %s en subir, existe y firmarLectura sin llamar a S3',
    async (ruta) => {
      // Arrange
      const almacen = crearAlmacenR2(CONFIG)

      // Act
      const subida = almacen.subir(ruta, new Uint8Array(), 'image/webp')
      const existencia = almacen.existe(ruta)
      const firma = almacen.firmarLectura(ruta, 60)

      // Assert
      await expect(subida).rejects.toThrow('Ruta de objeto inválida')
      await expect(existencia).rejects.toMatchObject({ codigo: 'FALLO' })
      await expect(firma).rejects.toMatchObject({ codigo: 'FALLO' })
      expect(enviar).not.toHaveBeenCalled()
      expect(firmarUrl).not.toHaveBeenCalled()
    },
  )
})
