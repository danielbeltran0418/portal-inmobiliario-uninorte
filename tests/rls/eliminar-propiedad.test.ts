import { randomUUID } from 'node:crypto'
import { describe, it, expect, vi, beforeAll, beforeEach, afterAll } from 'vitest'
import type { SupabaseClient } from '@supabase/supabase-js'
import { clienteAdmin, sesionVendedor } from './ayudantes'
import { crearAlmacenMemoria, type AlmacenMemoria } from '@/lib/almacenamiento/memoria'
import { establecerAlmacenParaPruebas } from '@/lib/almacenamiento'

// eliminarPropiedad() depende de crearClienteServidor() (cookies() de
// next/headers) y de crearClienteAdmin() (import 'server-only', que revienta
// bajo Node/Vitest sin la condicion "react-server" de Next -- ver el
// comentario de tests/unit/accion-propiedades.test.ts). Se sustituyen ambos:
// el de vendedor cambia de sesion segun la prueba, y el admin es SIEMPRE el
// service_role real de ayudantes.ts. Los objetos de las fotos viven en el
// almacen (R2 en produccion): aqui se inyecta el almacen en memoria, que
// valida rutas igual que R2. Lo que se ejercita es el codigo REAL de
// drenarLimpieza() contra ese almacen, no una reescritura suya.
let clienteActual: SupabaseClient
let almacen: AlmacenMemoria

vi.mock('server-only', () => ({}))
vi.mock('@/lib/supabase/cliente-servidor', () => ({
  crearClienteServidor: async () => clienteActual,
}))
vi.mock('@/lib/supabase/cliente-admin', () => ({
  crearClienteAdmin: () => clienteAdmin(),
}))
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }))

const { eliminarPropiedad } = await import('@/app/(vendedor)/panel/propiedades/acciones')

beforeEach(() => {
  almacen = crearAlmacenMemoria()
  establecerAlmacenParaPruebas(almacen)
})
afterAll(() => {
  establecerAlmacenParaPruebas(null)
})

async function crearBorrador(cliente: SupabaseClient, vendedorId: string) {
  const { data, error } = await cliente
    .from('propiedades')
    .insert({
      vendedor_id: vendedorId,
      titulo: 'Casa de prueba para eliminarPropiedad',
      descripcion: 'Descripcion suficiente para la prueba.',
      slug: `prueba-eliminar-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`,
      operacion: 'venta',
      tipo_inmueble: 'casa',
      precio: 100000000,
    })
    .select('id')
    .single()
  expect(error).toBeNull()
  return data!.id as string
}

async function filasEnCola(ruta: string): Promise<{ id: number }[]> {
  const { data } = await clienteAdmin()
    .from('limpieza_almacenamiento').select('id').eq('ruta', ruta)
  return data ?? []
}

describe('eliminarPropiedad: drena la cola de limpieza del almacen de verdad', () => {
  beforeAll(async () => {
    await clienteAdmin().from('limpieza_almacenamiento').delete().neq('id', 0)
  })
  it('borra la propiedad, y el objeto deja de estar en el almacen (no solo la fila)', async () => {
    const cliente = await sesionVendedor()
    clienteActual = cliente
    const { data: usuario } = await cliente.auth.getUser()
    const vendedorId = usuario.user!.id

    const propiedadId = await crearBorrador(cliente, vendedorId)

    // <vendedor>/<propiedad>/<uuid>.webp: la forma que exige el almacen y la base.
    const ruta = `${vendedorId}/${propiedadId}/${randomUUID()}.webp`
    await almacen.subir(ruta, new TextEncoder().encode('contenido real de prueba'), 'image/webp')

    const { error: errorImagen } = await cliente.from('imagenes_propiedad').insert({
      propiedad_id: propiedadId,
      ruta_storage: ruta,
      alt_text: 'Fachada de la casa que se va a borrar',
    })
    expect(errorImagen).toBeNull()

    // Control positivo antes de borrar: el objeto esta de verdad en el almacen.
    // Sin esto, "ya no esta" podria ser porque nunca llego a subirse.
    expect(almacen.objetos.has(ruta)).toBe(true)

    const r = await eliminarPropiedad(propiedadId)
    expect(r).toEqual({})

    // La fila ya no esta (leido con service_role, que salta RLS).
    const { data: propiedadEnBase } = await clienteAdmin()
      .from('propiedades').select('id').eq('id', propiedadId)
    expect(propiedadEnBase ?? []).toHaveLength(0)

    // El CASCADE se llevo la imagen por delante.
    const { data: imagenEnBase } = await clienteAdmin()
      .from('imagenes_propiedad').select('id').eq('propiedad_id', propiedadId)
    expect(imagenEnBase ?? []).toHaveLength(0)

    // El punto entero de la cola: el objeto ya no esta en el almacen.
    expect(almacen.objetos.has(ruta)).toBe(false)

    // Y la cola ya no tiene la ruta pendiente: drenarLimpieza() la quito
    // despues de confirmar el borrado en el almacen.
    expect(await filasEnCola(ruta)).toHaveLength(0)
  })

  it('si el almacen no confirma el borrado, la ruta se queda en la cola; el siguiente drenado la completa', async () => {
    const cliente = await sesionVendedor()
    clienteActual = cliente
    const { data: usuario } = await cliente.auth.getUser()
    const vendedorId = usuario.user!.id

    const propiedadId = await crearBorrador(cliente, vendedorId)
    const ruta = `${vendedorId}/${propiedadId}/${randomUUID()}.webp`
    await almacen.subir(ruta, new Uint8Array([1, 2, 3]), 'image/webp')
    const { error: errorImagen } = await cliente.from('imagenes_propiedad').insert({
      propiedad_id: propiedadId,
      ruta_storage: ruta,
      alt_text: 'Fachada de la casa con almacen caido',
    })
    expect(errorImagen).toBeNull()

    // Almacen cuya peticion de borrado falla entera: devuelve [] (ninguna ruta confirmada).
    establecerAlmacenParaPruebas({ ...almacen, borrar: async () => [] })
    const r = await eliminarPropiedad(propiedadId)

    // La propiedad si se borra: el fallo es del almacen, no de la base.
    expect(r).toEqual({})
    expect(almacen.objetos.has(ruta)).toBe(true)
    expect(await filasEnCola(ruta)).toHaveLength(1)

    // Caso positivo en la misma prueba: con el almacen sano, el siguiente
    // borrado drena la cola y se lleva el objeto y la fila pendiente.
    establecerAlmacenParaPruebas(almacen)
    const otra = await crearBorrador(cliente, vendedorId)
    expect(await eliminarPropiedad(otra)).toEqual({})
    expect(almacen.objetos.has(ruta)).toBe(false)
    expect(await filasEnCola(ruta)).toHaveLength(0)
  })
})

describe('eliminarPropiedad: un vendedor no puede borrar la propiedad de otro', () => {
  let idA = ''
  let clienteA: SupabaseClient
  let clienteB: SupabaseClient
  let propiedadDeA = ''

  beforeAll(async () => {
    clienteA = await sesionVendedor()
    clienteB = await sesionVendedor()
    const { data: usuarioA } = await clienteA.auth.getUser()
    idA = usuarioA.user!.id

    clienteActual = clienteA
    propiedadDeA = await crearBorrador(clienteA, idA)
  })

  it('el vendedor B no puede borrar la propiedad del vendedor A: cero filas y dato intacto', async () => {
    clienteActual = clienteB

    const r = await eliminarPropiedad(propiedadDeA)

    // RLS (propiedades_borrado_dueno) filtra la fila antes del DELETE: cero
    // filas afectadas, error nulo del lado de PostgREST. eliminarPropiedad lo
    // traduce en el mensaje generico -- lo que importa es que la fila SIGUE
    // ahi, comprobado con service_role.
    expect(r.error).toBeTruthy()

    const { data: enBase } = await clienteAdmin()
      .from('propiedades').select('id, vendedor_id').eq('id', propiedadDeA)
    expect(enBase).toHaveLength(1)
    expect(enBase![0]!.vendedor_id).toBe(idA)
  })

  it('CASO POSITIVO en la misma suite: el vendedor A (el dueno) SI puede borrar su propia propiedad', async () => {
    clienteActual = clienteA

    const r = await eliminarPropiedad(propiedadDeA)

    expect(r).toEqual({})
    const { data: enBase } = await clienteAdmin()
      .from('propiedades').select('id').eq('id', propiedadDeA)
    expect(enBase ?? []).toHaveLength(0)
  })
})
