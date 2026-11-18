import { describe, expect, it } from 'vitest'
import { crearAlmacenMemoria } from '@/lib/almacenamiento/memoria'
import { ErrorAlmacen } from '@/lib/almacenamiento/tipos'

const VENDEDOR = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'
const PROPIEDAD = 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb'

function rutaValida(indice: number): string {
  const uuid = `${indice.toString(16).padStart(8, '0')}-0000-4000-8000-000000000000`
  return `${VENDEDOR}/${PROPIEDAD}/${uuid}.webp`
}

describe('crearAlmacenMemoria', () => {
  it('guarda el objeto subido con su tipo de contenido', async () => {
    // Arrange
    const almacen = crearAlmacenMemoria()
    const ruta = rutaValida(1)

    // Act
    await almacen.subir(ruta, new Uint8Array([7, 8]), 'image/webp')

    // Assert
    expect(almacen.objetos.get(ruta)).toEqual({
      contenido: new Uint8Array([7, 8]),
      tipo: 'image/webp',
    })
  })

  it('copia el contenido para que cambios posteriores del buffer no alteren lo guardado', async () => {
    // Arrange
    const almacen = crearAlmacenMemoria()
    const ruta = rutaValida(1)
    const buffer = new Uint8Array([1, 2])

    // Act
    await almacen.subir(ruta, buffer, 'image/webp')
    buffer[0] = 99

    // Assert
    expect(almacen.objetos.get(ruta)?.contenido[0]).toBe(1)
  })

  it('existe distingue objetos subidos de ausentes', async () => {
    // Arrange
    const almacen = crearAlmacenMemoria()
    const ruta = rutaValida(1)
    await almacen.subir(ruta, new Uint8Array(), 'image/webp')

    // Act
    const presente = await almacen.existe(ruta)
    const ausente = await almacen.existe(rutaValida(2))

    // Assert
    expect(presente).toBe(true)
    expect(ausente).toBe(false)
  })

  it('borrar elimina los objetos existentes y da por borrados los ausentes', async () => {
    // Arrange
    const almacen = crearAlmacenMemoria()
    const existente = rutaValida(1)
    const ausente = rutaValida(2)
    await almacen.subir(existente, new Uint8Array(), 'image/webp')

    // Act
    const borradas = await almacen.borrar([existente, ausente])

    // Assert
    expect(borradas).toEqual([existente, ausente])
    expect(almacen.objetos.has(existente)).toBe(false)
  })

  it('borrar ignora rutas inválidas y no las devuelve', async () => {
    // Arrange
    const almacen = crearAlmacenMemoria()
    const valida = rutaValida(1)

    // Act
    const borradas = await almacen.borrar(['../x', valida])

    // Assert
    expect(borradas).toEqual([valida])
  })

  it('firmarLectura devuelve una URL memoria con la vigencia', async () => {
    // Arrange
    const almacen = crearAlmacenMemoria()
    const ruta = rutaValida(1)

    // Act
    const url = await almacen.firmarLectura(ruta, 120)

    // Assert
    expect(url).toBe(`memoria://${ruta}?expira=120`)
  })

  it.each(['../x', 'a/b.webp', `${VENDEDOR}//${PROPIEDAD}/x.webp`])(
    'rechaza la ruta inválida %s con ErrorAlmacen FALLO',
    async (ruta) => {
      // Arrange
      const almacen = crearAlmacenMemoria()

      // Act
      const subida = almacen.subir(ruta, new Uint8Array(), 'image/webp')

      // Assert
      await expect(subida).rejects.toMatchObject({ codigo: 'FALLO' })
      await expect(subida).rejects.toBeInstanceOf(ErrorAlmacen)
      expect(almacen.objetos.size).toBe(0)
    },
  )
})
