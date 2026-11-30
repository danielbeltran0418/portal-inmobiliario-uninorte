import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { clienteAdmin, crearUsuarioDePrueba } from './ayudantes'
import { crearClientePublico } from '@/lib/supabase/cliente-publico'
import { listarPropiedadesPublicas } from '@/lib/catalogo/consultas'
import { crearAlmacenMemoria, type AlmacenMemoria } from '@/lib/almacenamiento/memoria'
import { establecerAlmacenParaPruebas } from '@/lib/almacenamiento'
import { ErrorAlmacen } from '@/lib/almacenamiento/tipos'

vi.mock('server-only', () => ({}))

const admin = clienteAdmin()
let usuario: string
let barrio: string
const ids: string[] = []
// Ruta de la foto de cada propiedad fixture (misma posicion que ids). Son
// rutas validas del almacen: <vendedor>/<propiedad>/<uuid>.webp.
const rutasDeImagen: string[] = []
let almacen: AlmacenMemoria

beforeEach(() => {
  almacen = crearAlmacenMemoria()
  establecerAlmacenParaPruebas(almacen)
})

beforeAll(async () => {
  usuario = await crearUsuarioDePrueba({ correo: `catalogo-${randomUUID()}@prueba.test`, password: 'CatalogoPrueba2026*', rol: 'vendedor' })
  const { data: barrios, error: errorBarrios } = await admin.from('barrios').select('id').eq('activo', true).limit(1)
  if (errorBarrios || !barrios?.length) throw new Error('Se necesita un barrio activo')
  barrio = barrios[0].id
  for (let i = 0; i < 3; i++) {
    const { data, error } = await admin.from('propiedades').insert({
      vendedor_id: usuario, barrio_id: barrio, slug: `catalogo-${randomUUID()}`, titulo: 'Casa de prueba del catalogo',
      descripcion: 'Descripción pública de prueba', operacion: 'venta', tipo_inmueble: 'casa', precio: 12345678.91,
    }).select('id').single()
    if (error) throw error
    ids.push(data.id)
    // direccion/latitud/longitud viven en propiedades_ubicacion desde
    // 20260914000100, no como columnas de `propiedades`.
    const { error: ubicacionError } = await admin.from('propiedades_ubicacion').insert({
      propiedad_id: data.id, direccion: 'DIRECCION PRIVADA DE PRUEBA', latitud: 10.999, longitud: -74.999,
    })
    if (ubicacionError) throw ubicacionError
    const ruta = `${usuario}/${data.id}/${randomUUID()}.webp`
    rutasDeImagen.push(ruta)
    const { error: imagenError } = await admin.from('imagenes_propiedad').insert({ propiedad_id: data.id, ruta_storage: ruta, alt_text: 'Casa de prueba', orden: 0 })
    if (imagenError) throw imagenError
    if (i !== 1) {
      const { error: publicarError } = await admin.from('propiedades').update({ estado: 'publicada' }).eq('id', data.id)
      if (publicarError) throw publicarError
    }
    if (i === 2) {
      const { error: borrarError } = await admin.from('imagenes_propiedad').delete().eq('propiedad_id', data.id)
      if (borrarError) throw borrarError
    }
  }
})
afterAll(async () => {
  if (ids.length) {
    await admin.from('propiedades').delete().in('id', ids)
    // Solo rutas de este fixture; nunca drenar ni limpiar datos de otras suites.
    for (const ruta of rutasDeImagen) await admin.from('limpieza_almacenamiento').delete().eq('ruta', ruta)
  }
  if (usuario) await admin.auth.admin.deleteUser(usuario)
  establecerAlmacenParaPruebas(null)
})
it('muestra la publicada con foto, excluye borrador y publicada sin foto, sin datos privados', async () => {
  const resultado = await listarPropiedadesPublicas(crearClientePublico(), barrio, { pagina: 1, precioMin: 12345678.91, precioMax: 12345678.91 })
  const visibles = resultado.propiedades.map(p => p.id)
  expect(visibles).toContain(ids[0])
  expect(visibles).not.toContain(ids[1])
  expect(visibles).not.toContain(ids[2])
  const propiedad = resultado.propiedades.find(p => p.id === ids[0])!
  expect(propiedad.imagenes_propiedad).toHaveLength(1)
  expect(JSON.stringify(propiedad)).not.toMatch(/direccion|latitud|longitud|DIRECCION PRIVADA|ruta_storage/)
})
it('los filtros acotan datos reales, con control positivo', async () => {
  const db = crearClientePublico()
  const positivo = await listarPropiedadesPublicas(db, barrio, { pagina: 1, precioMin: 12345678.91, precioMax: 12345678.91, operacion: 'venta' })
  expect(positivo.propiedades.map(p => p.id)).toContain(ids[0])
  const negativo = await listarPropiedadesPublicas(db, barrio, { pagina: 1, precioMin: 12345678.91, precioMax: 12345678.91, operacion: 'arriendo' })
  expect(negativo.propiedades.map(p => p.id)).not.toContain(ids[0])
})

vi.mock('@/lib/supabase/cliente-admin', () => ({ crearClienteAdmin: () => clienteAdmin() }))

async function idImagenPrincipal(): Promise<string> {
  const { data: imagen, error } = await admin.from('imagenes_propiedad').select('id').eq('propiedad_id', ids[0]!).single()
  if (error) throw error
  return imagen.id
}

async function pedirFoto(imagenId: string): Promise<Response> {
  const { GET } = await import('@/app/imagen/[id]/route')
  return GET(new Request('http://localhost/imagen/prueba'), { params: Promise.resolve({ id: imagenId }) })
}

async function fijarEstadoPrincipal(estado: 'publicada' | 'pausada'): Promise<void> {
  const { error } = await admin.from('propiedades').update({ estado }).eq('id', ids[0]!)
  if (error) throw error
}

it('la ruta publica redirige a la firma del objeto mientras la propiedad esta publicada', async () => {
  await fijarEstadoPrincipal('publicada')
  const ruta = rutasDeImagen[0]!
  await almacen.subir(ruta, Buffer.from('archivo de prueba de descarga'), 'image/webp')

  const respuesta = await pedirFoto(await idImagenPrincipal())

  expect(respuesta.status).toBe(307)
  // La firma es la que emite el almacen (caducidad 600 s, como SEGUNDOS_FIRMA de la ruta).
  expect(respuesta.headers.get('location')).toBe(`memoria://${ruta}?expira=600`)
})

it('al pausar la propiedad, la ruta publica responde 404 aunque el objeto siga en el almacen', async () => {
  await fijarEstadoPrincipal('publicada')
  const ruta = rutasDeImagen[0]!
  await almacen.subir(ruta, Buffer.from('archivo de prueba de descarga'), 'image/webp')
  const imagenId = await idImagenPrincipal()
  // Control positivo: mientras esta publicada, la misma foto redirige.
  expect((await pedirFoto(imagenId)).status).toBe(307)

  await fijarEstadoPrincipal('pausada')

  expect(almacen.objetos.has(ruta)).toBe(true)
  expect((await pedirFoto(imagenId)).status).toBe(404)
  await fijarEstadoPrincipal('publicada')
})

it('si el objeto no esta en el almacen, responde 404 (no 503)', async () => {
  await fijarEstadoPrincipal('publicada')
  const ruta = rutasDeImagen[0]!
  const imagenId = await idImagenPrincipal()
  await almacen.subir(ruta, Buffer.from('archivo de prueba de descarga'), 'image/webp')
  // Control positivo: con el objeto presente, la ruta redirige.
  expect((await pedirFoto(imagenId)).status).toBe(307)

  almacen.objetos.delete(ruta)

  expect((await pedirFoto(imagenId)).status).toBe(404)
})

it('si el almacen falla al comprobar el objeto, responde 503 (no 404)', async () => {
  await fijarEstadoPrincipal('publicada')
  const ruta = rutasDeImagen[0]!
  const imagenId = await idImagenPrincipal()
  await almacen.subir(ruta, Buffer.from('archivo de prueba de descarga'), 'image/webp')
  // Control positivo: con el almacen sano, la ruta redirige.
  expect((await pedirFoto(imagenId)).status).toBe(307)

  establecerAlmacenParaPruebas({
    ...almacen,
    existe: async () => {
      throw new ErrorAlmacen('FALLO', 'R2 no responde')
    },
  })

  expect((await pedirFoto(imagenId)).status).toBe(503)
})
