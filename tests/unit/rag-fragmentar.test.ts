import { describe, it, expect } from 'vitest'
import {
  fragmentarMarkdown,
  MAXIMO_CARACTERES_FRAGMENTO,
  textoIndexable,
  type DatosIndexables,
} from '@/lib/rag/fragmentar'

describe('fragmentarMarkdown', () => {
  it('parte por secciones ## y antepone el título del documento', () => {
    const md = '# Guía de compra\n\nIntro general.\n\n## Reserva\n\nLa reserva cuesta X.\n\n## Escrituras\n\nSe firman en notaría.\n'

    const fragmentos = fragmentarMarkdown('guia.md', md)

    expect(fragmentos).toEqual([
      { fuente: 'guia.md', orden: 0, titulo: 'Guía de compra', contenido: 'Intro general.' },
      { fuente: 'guia.md', orden: 1, titulo: 'Guía de compra: Reserva', contenido: 'La reserva cuesta X.' },
      { fuente: 'guia.md', orden: 2, titulo: 'Guía de compra: Escrituras', contenido: 'Se firman en notaría.' },
    ])
  })

  it('numera el orden de 0 a n-1 sin huecos', () => {
    const md = '# D\n\n## A\n\nuno\n\n## B\n\ndos\n\n## C\n\ntres'

    const fragmentos = fragmentarMarkdown('d.md', md)

    expect(fragmentos.map((f) => f.orden)).toEqual([0, 1, 2])
  })

  it('usa el nombre de la fuente como título si el documento no tiene # de título', () => {
    const md = 'Texto previo.\n\n## Sección\n\nCuerpo.'

    const fragmentos = fragmentarMarkdown('sin-titulo.md', md)

    expect(fragmentos).toEqual([
      { fuente: 'sin-titulo.md', orden: 0, titulo: 'sin-titulo.md', contenido: 'Texto previo.' },
      { fuente: 'sin-titulo.md', orden: 1, titulo: 'sin-titulo.md: Sección', contenido: 'Cuerpo.' },
    ])
  })

  it('ignora las secciones vacías', () => {
    const md = '# T\n\n## Vacía\n\n## Llena\n\nTexto.'

    const fragmentos = fragmentarMarkdown('t.md', md)

    expect(fragmentos).toEqual([{ fuente: 't.md', orden: 0, titulo: 'T: Llena', contenido: 'Texto.' }])
  })

  it('parte por párrafos una sección que supera el máximo, sin cortar párrafos', () => {
    const p1 = 'a'.repeat(500)
    const p2 = 'b'.repeat(500)
    const p3 = 'c'.repeat(500)
    const md = `# D\n\n## Larga\n\n${p1}\n\n${p2}\n\n${p3}`

    const fragmentos = fragmentarMarkdown('d.md', md)

    expect(fragmentos.map((f) => f.contenido)).toEqual([`${p1}\n\n${p2}`, p3])
    expect(fragmentos.map((f) => f.titulo)).toEqual(['D: Larga', 'D: Larga'])
  })

  it('ningún fragmento supera el máximo, ni siquiera un párrafo único gigante', () => {
    const gigante = 'x'.repeat(3000)
    const md = `# D\n\n## Enorme\n\n${gigante}`

    const fragmentos = fragmentarMarkdown('d.md', md)

    for (const f of fragmentos) {
      expect(f.contenido.length).toBeLessThanOrEqual(MAXIMO_CARACTERES_FRAGMENTO)
    }
    expect(fragmentos.map((f) => f.contenido.length)).toEqual([1200, 1200, 600])
    expect(fragmentos.map((f) => f.contenido).join('')).toBe(gigante)
  })

  it('acepta finales de línea CRLF sin dejar \\r en el contenido', () => {
    const md = '# Doc\r\n\r\n## Sec\r\n\r\nLinea uno.\r\n\r\nLinea dos.'

    const fragmentos = fragmentarMarkdown('crlf.md', md)

    expect(fragmentos).toEqual([
      { fuente: 'crlf.md', orden: 0, titulo: 'Doc: Sec', contenido: 'Linea uno.\n\nLinea dos.' },
    ])
    expect(fragmentos[0]!.contenido).not.toContain('\r')
  })
})

describe('textoIndexable', () => {
  const propiedad: DatosIndexables & { precio: number } = {
    titulo: 'Casa bonita',
    tipo_inmueble: 'casa',
    operacion: 'venta',
    descripcion: 'Con patio amplio.',
    habitaciones: 3,
    banos: 2,
    area_m2: 120,
    estrato: 4,
    parqueaderos: 1,
    barrio: { nombre: 'Riomar', ciudad: 'Barranquilla' },
    precio: 850000000,
  }

  it('incluye título, tipo, operación, barrio, ciudad, rasgos y descripción', () => {
    const texto = textoIndexable(propiedad)

    expect(texto).toContain('Casa bonita')
    expect(texto).toContain('casa en venta en Riomar, Barranquilla')
    expect(texto).toContain('3 habitaciones')
    expect(texto).toContain('2 baños')
    expect(texto).toContain('120 m²')
    expect(texto).toContain('estrato 4')
    expect(texto).toContain('1 parqueaderos')
    expect(texto).toContain('Con patio amplio.')
  })

  it('no incluye el precio', () => {
    const texto = textoIndexable(propiedad)

    expect(texto).not.toContain('850000000')
    expect(texto).not.toContain('850')
  })

  it('omite los rasgos que son null y no imprime barrio vacío', () => {
    const texto = textoIndexable({
      titulo: 'Lote',
      tipo_inmueble: 'lote',
      operacion: 'venta',
      descripcion: null,
      habitaciones: null,
      banos: null,
      area_m2: null,
      estrato: null,
      parqueaderos: 0,
      barrio: null,
    })

    expect(texto).not.toContain('habitaciones')
    expect(texto).not.toContain('baños')
    expect(texto).not.toContain('m²')
    expect(texto).not.toContain('estrato')
    expect(texto).not.toContain('parqueaderos')
    expect(texto).not.toContain('undefined')
    expect(texto).not.toContain('null')
    expect(texto).toBe('Lote\nlote en venta.')
  })
})
