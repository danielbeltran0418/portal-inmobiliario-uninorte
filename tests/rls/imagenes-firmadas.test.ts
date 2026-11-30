import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest'
import type { SupabaseClient } from '@supabase/supabase-js'
import { randomUUID } from 'node:crypto'
import { clienteAdmin, clienteComo, crearUsuarioDePrueba, sesionVendedor } from './ayudantes'
import { crearAlmacenMemoria } from '@/lib/almacenamiento/memoria'
import { establecerAlmacenParaPruebas } from '@/lib/almacenamiento'

// firmarImagenes() llama a crearClienteServidor(), que depende de cookies() de
// next/headers -- solo resuelve dentro de una peticion real de Next. Aqui se
// sustituye por el cliente autenticado que la prueba necesite en cada momento,
// para ejercitar la funcion REAL contra la pila de Supabase real y su RLS. El
// almacen es el de memoria: firmar no toca R2 y devuelve memoria://<ruta>.
vi.mock('server-only', () => ({}))
let clienteActual: SupabaseClient

vi.mock('@/lib/supabase/cliente-servidor', () => ({
  crearClienteServidor: async () => clienteActual,
}))

const { firmarImagenes } = await import('@/lib/imagenes/firmar')

const VIGENCIA_SEGUNDOS = 3600
const SUPER_ADMIN = { correo: `firmas-super-${randomUUID()}@prueba.test`, password: 'ClaveDePrueba123!' }
const admin = clienteAdmin()

function urlFirmadaDe(ruta: string): string {
  return `memoria://${ruta}?expira=${VIGENCIA_SEGUNDOS}`
}

/** Propiedad en borrador (privada) con una foto de su dueno. Devuelve la ruta de la foto. */
async function fotoDeBorrador(duenoId: string, barrioId: string): Promise<string> {
  const { data, error } = await admin.from('propiedades').insert({
    vendedor_id: duenoId,
    barrio_id: barrioId,
    slug: `firmas-${randomUUID().slice(0, 8)}`,
    titulo: 'Propiedad de prueba de firmas',
    descripcion: 'Descripcion suficiente para la prueba.',
    operacion: 'venta',
    tipo_inmueble: 'casa',
    precio: 100000000,
    estado: 'borrador',
  }).select('id').single()
  if (error) throw error

  const ruta = `${duenoId}/${data!.id}/${randomUUID()}.webp`
  const { error: errorFoto } = await admin.from('imagenes_propiedad').insert({
    propiedad_id: data!.id, ruta_storage: ruta, alt_text: 'Foto de prueba de firmas', orden: 0,
  })
  if (errorFoto) throw errorFoto
  return ruta
}

describe('firmarImagenes', () => {
  let almacen: ReturnType<typeof crearAlmacenMemoria>
  let clienteA: SupabaseClient
  let clienteB: SupabaseClient
  let superAdmin: SupabaseClient
  let idA: string
  let rutaA: string
  let rutaB: string

  beforeAll(async () => {
    almacen = crearAlmacenMemoria()
    establecerAlmacenParaPruebas(almacen)

    clienteA = await sesionVendedor()
    clienteB = await sesionVendedor()
    idA = (await clienteA.auth.getUser()).data.user!.id
    const idB = (await clienteB.auth.getUser()).data.user!.id

    await crearUsuarioDePrueba({ ...SUPER_ADMIN, rol: 'super_admin' })
    superAdmin = await clienteComo(SUPER_ADMIN.correo, SUPER_ADMIN.password)

    const { data: barrio } = await admin.from('barrios').select('id').eq('slug', 'riomar').single()
    rutaA = await fotoDeBorrador(idA, barrio!.id)
    rutaB = await fotoDeBorrador(idB, barrio!.id)
  })

  afterAll(() => {
    establecerAlmacenParaPruebas(null)
  })

  it('vendedor A: firma su ruta y NO la de B (CASO POSITIVO y denegacion en la misma prueba)', async () => {
    clienteActual = clienteA
    const resultado = await firmarImagenes([rutaA, rutaB])

    // Positivo: la ruta propia se firma con la URL del almacen.
    expect(resultado.get(rutaA)).toBe(urlFirmadaDe(rutaA))
    // Denegacion: la ruta de B queda fuera del Map. El motivo es la RLS de
    // imagenes_propiedad: la lectura como A no devuelve la fila de B (la
    // propiedad es un borrador ajeno), asi que firmarImagenes() nunca la firma.
    expect(resultado.has(rutaB)).toBe(false)
    expect(resultado.size).toBe(1)

    const { data, error } = await clienteA.from('imagenes_propiedad')
      .select('ruta_storage').eq('ruta_storage', rutaB)
    expect(error).toBeNull()
    expect(data).toEqual([])
  })

  it('super_admin: puede firmar la ruta de A y la de B (la politica imagenes_lectura_super_admin lo permite)', async () => {
    clienteActual = superAdmin
    const resultado = await firmarImagenes([rutaA, rutaB])

    expect(resultado.size).toBe(2)
    expect(resultado.get(rutaA)).toBe(urlFirmadaDe(rutaA))
    expect(resultado.get(rutaB)).toBe(urlFirmadaDe(rutaB))
  })

  it('una ruta inexistente no lanza: firmarImagenes devuelve un Map vacio', async () => {
    clienteActual = clienteA
    const resultado = await firmarImagenes([`${idA}/no-existe-de-verdad.webp`])

    expect(resultado.size).toBe(0)
  })
})
