import { describe, expect, it } from 'vitest'
import { existsSync, readdirSync, statSync } from 'node:fs'
import { basename, dirname } from 'node:path'
import sharp from 'sharp'
import { CLAVES_FOTOS, FOTOS_POR_PROPIEDAD, fotosDePropiedad, fotoComoWebp } from '../../scripts/fotos-prueba'

describe('fotos de las publicaciones de demostración', () => {
  it('hay un juego de fotos para cada una de las 10 publicaciones del seed', () => {
    expect(CLAVES_FOTOS).toHaveLength(10)
  })

  it.each(CLAVES_FOTOS)('%s: 6 fotos reales en el repo, en orden, y ninguna sobrante en su carpeta', (clave) => {
    const fotos = fotosDePropiedad(clave)
    expect(fotos).toHaveLength(FOTOS_POR_PROPIEDAD)
    for (const { ruta } of fotos) {
      expect(existsSync(ruta), ruta).toBe(true)
      expect(statSync(ruta).size).toBeGreaterThan(30_000)
    }
    const nombres = fotos.map((f) => basename(f.ruta))
    // En orden de galería, y la primera (la portada) es siempre el exterior: 01-...
    expect(nombres).toEqual([...nombres].sort())
    expect(nombres[0]).toMatch(/^01-[a-z-]+\.jpg$/)
    // Lo que hay en disco es exactamente lo catalogado: una foto suelta nunca se sube.
    expect(readdirSync(dirname(fotos[0]!.ruta)).sort()).toEqual([...nombres].sort())
  })

  it.each(CLAVES_FOTOS)('%s: cada foto tiene un texto alternativo propio, descriptivo y sin repetir', (clave) => {
    const textos = fotosDePropiedad(clave).map((f) => f.alt)
    for (const alt of textos) {
      expect(alt.length).toBeGreaterThanOrEqual(15)
      expect(alt.length).toBeLessThanOrEqual(200)
    }
    expect(new Set(textos).size).toBe(textos.length)
  })

  it('convierte la foto a WebP, como hace la app al subir, y la acota a 1600 px', async () => {
    const webp = await fotoComoWebp(fotosDePropiedad('alto-prado-piscina')[0]!.ruta)
    const meta = await sharp(webp).metadata()
    expect(meta.format).toBe('webp')
    expect(Math.max(meta.width ?? 0, meta.height ?? 0)).toBeLessThanOrEqual(1600)
  })
})
