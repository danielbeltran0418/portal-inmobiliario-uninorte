import { expect, it, vi } from 'vitest'
// La cadena de imports llega a src/lib/almacenamiento, marcado con 'server-only'.
vi.mock('server-only', () => ({}))
const firma = vi.fn()
const existe = vi.fn()
const consulta = vi.fn()
vi.mock('@/lib/supabase/cliente-publico', () => ({ crearClientePublico: () => ({ from: () => ({ select: () => ({ eq: () => ({ maybeSingle: consulta }) }) }) }) }))
const obtenerAlmacen = vi.fn(() => ({ existe, firmarLectura: firma }))
vi.mock('@/lib/almacenamiento', () => ({ obtenerAlmacen: () => obtenerAlmacen() }))
const { GET } = await import('@/app/imagen/[id]/route')
const contexto = { params: Promise.resolve({ id: '12345678-1234-4234-8234-123456789abc' }) }
it('no firma una imagen invisible para anon', async () => {
  firma.mockClear()
  consulta.mockResolvedValue({ data: null, error: null })
  expect((await GET(new Request('http://localhost/imagen/id'), contexto)).status).toBe(404)
  expect(firma).not.toHaveBeenCalled()
})
it('firma solo la ruta de una propiedad publicada y deja cachear el salto MENOS que la firma', async () => {
  consulta.mockResolvedValue({ data: { ruta_storage: 'dueno/casa/foto.webp', propiedades: { estado: 'publicada' } }, error: null })
  existe.mockResolvedValue(true)
  firma.mockResolvedValue('https://cuenta.r2.cloudflarestorage.com/fotos/firma')
  const respuesta = await GET(new Request('http://localhost/imagen/id'), contexto)
  expect(respuesta.status).toBe(307)
  expect(respuesta.headers.get('location')).toBe('https://cuenta.r2.cloudflarestorage.com/fotos/firma')
  const [, segundosFirma] = firma.mock.calls.at(-1)! as [string, number]
  expect(firma).toHaveBeenCalledWith('dueno/casa/foto.webp', segundosFirma)
  const cache = respuesta.headers.get('cache-control')!
  const maxAge = Number(/max-age=(\d+)/.exec(cache)![1])
  const sMaxAge = Number(/s-maxage=(\d+)/.exec(cache)![1])
  // Una redireccion cacheada nunca puede apuntar a una firma ya caducada.
  expect(cache).toMatch(/^public/)
  expect(Math.max(maxAge, sMaxAge)).toBeLessThan(segundosFirma)
  expect(maxAge).toBeGreaterThan(0)
})

it('los errores no se cachean', async () => {
  consulta.mockResolvedValue({ data: null, error: { message: 'caida' } })
  const respuesta = await GET(new Request('http://localhost/imagen/id'), contexto)
  expect(respuesta.status).toBe(503)
  expect(respuesta.headers.get('cache-control')).toBe('no-store')
})
it('falla cerrado incluso si una fila no publicada llega desde la consulta', async () => {
  firma.mockClear()
  consulta.mockResolvedValue({ data: { ruta_storage: 'privada', propiedades: { estado: 'borrador' } }, error: null })
  expect((await GET(new Request('http://localhost/imagen/id'), contexto)).status).toBe(404)
  expect(firma).not.toHaveBeenCalled()
})

it('un objeto ausente del almacen es 404 sin firmar; un fallo del almacen es 503', async () => {
  consulta.mockResolvedValue({ data: { ruta_storage: 'dueno/casa/foto.webp', propiedades: { estado: 'publicada' } }, error: null })
  firma.mockClear()
  existe.mockResolvedValueOnce(false)
  const ausente = await GET(new Request('http://localhost/imagen/id'), contexto)
  expect(ausente.status).toBe(404)
  expect(firma).not.toHaveBeenCalled()

  existe.mockRejectedValueOnce(new Error('R2 caido'))
  const caido = await GET(new Request('http://localhost/imagen/id'), contexto)
  expect(caido.status).toBe(503)
  expect(caido.headers.get('cache-control')).toBe('no-store')

  // Control positivo: con el objeto presente, redirige.
  existe.mockResolvedValueOnce(true)
  firma.mockResolvedValueOnce('https://cuenta.r2.cloudflarestorage.com/fotos/firma')
  expect((await GET(new Request('http://localhost/imagen/id'), contexto)).status).toBe(307)
})

it('un almacen sin configurar (R2_* ausentes) responde 503, no 500; configurado responde 307 (caso positivo)', async () => {
  consulta.mockResolvedValue({ data: { ruta_storage: 'dueno/casa/foto.webp', propiedades: { estado: 'publicada' } }, error: null })
  obtenerAlmacen.mockImplementationOnce(() => { throw new Error('Faltan variables de entorno de R2') })
  const sinConfigurar = await GET(new Request('http://localhost/imagen/id'), contexto)
  expect(sinConfigurar.status).toBe(503)
  expect(sinConfigurar.headers.get('cache-control')).toBe('no-store')

  existe.mockResolvedValueOnce(true)
  firma.mockResolvedValueOnce('https://cuenta.r2.cloudflarestorage.com/b/dueno/casa/foto.webp?X-Amz-Signature=x')
  const configurado = await GET(new Request('http://localhost/imagen/id'), contexto)
  expect(configurado.status).toBe(307)
})
