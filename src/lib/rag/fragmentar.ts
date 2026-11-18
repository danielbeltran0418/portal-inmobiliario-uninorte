/**
 * Fragmentación de la base de conocimiento (docs/conocimiento/*.md) y armado
 * del texto que se indexa por propiedad. Funciones puras: se prueban sin red.
 */

export interface Fragmento {
  fuente: string
  orden: number
  titulo: string
  contenido: string
}

/** Un fragmento largo diluye el embedding; se parte por párrafos. */
export const MAXIMO_CARACTERES_FRAGMENTO = 1_200

function partirPorParrafos(texto: string): string[] {
  const parrafos = texto.split(/\n\s*\n/).map((p) => p.trim()).filter(Boolean)
  const partes: string[] = []
  let actual = ''
  for (const parrafo of parrafos) {
    const candidato = actual ? `${actual}\n\n${parrafo}` : parrafo
    if (candidato.length <= MAXIMO_CARACTERES_FRAGMENTO || !actual) {
      actual = candidato
    } else {
      partes.push(actual)
      actual = parrafo
    }
  }
  if (actual) partes.push(actual)
  // Un párrafo solo más largo que el máximo se corta en seco, por puntos de
  // código (Array.from) para no partir un emoji en dos mitades sueltas.
  return partes.flatMap((p) => {
    const caracteres = Array.from(p)
    if (caracteres.length <= MAXIMO_CARACTERES_FRAGMENTO) return [p]
    const trozos: string[] = []
    for (let i = 0; i < caracteres.length; i += MAXIMO_CARACTERES_FRAGMENTO) {
      trozos.push(caracteres.slice(i, i + MAXIMO_CARACTERES_FRAGMENTO).join(''))
    }
    return trozos
  })
}

/**
 * Parte un documento Markdown por secciones `## `. El título del documento
 * (`# `) se antepone al de cada sección para que el fragmento tenga contexto
 * por sí solo. El texto antes de la primera sección es un fragmento más.
 */
export function fragmentarMarkdown(fuente: string, markdown: string): Fragmento[] {
  const lineas = markdown.replace(/\r\n/g, '\n').split('\n')
  const tituloDoc = lineas.find((l) => /^#\s+/.test(l))?.replace(/^#\s+/, '').trim() ?? fuente

  const secciones: { titulo: string; cuerpo: string[] }[] = [{ titulo: tituloDoc, cuerpo: [] }]
  for (const linea of lineas) {
    if (/^#\s+/.test(linea)) continue
    const encabezado = linea.match(/^##\s+(.*)$/)
    if (encabezado) secciones.push({ titulo: `${tituloDoc}: ${encabezado[1]!.trim()}`, cuerpo: [] })
    else secciones.at(-1)!.cuerpo.push(linea)
  }

  const fragmentos: Fragmento[] = []
  for (const seccion of secciones) {
    const cuerpo = seccion.cuerpo.join('\n').trim()
    if (!cuerpo) continue
    for (const contenido of partirPorParrafos(cuerpo)) {
      fragmentos.push({ fuente, orden: fragmentos.length, titulo: seccion.titulo.slice(0, 200), contenido })
    }
  }
  return fragmentos
}

export interface DatosIndexables {
  titulo: string
  tipo_inmueble: string
  operacion: string
  descripcion?: string | null
  habitaciones?: number | null
  banos?: number | null
  area_m2?: number | null
  estrato?: number | null
  parqueaderos?: number | null
  barrio?: { nombre: string; ciudad?: string | null } | null
}

/**
 * El texto que representa a una propiedad en el índice. No lleva el precio:
 * una búsqueda como "apartamento barato" no debe parecerse a un número, y el
 * precio ya se filtra con los filtros exactos del catálogo.
 */
export function textoIndexable(p: DatosIndexables): string {
  const lugar = p.barrio ? [p.barrio.nombre, p.barrio.ciudad].filter(Boolean).join(', ') : ''
  const rasgos = [
    p.habitaciones != null ? `${p.habitaciones} habitaciones` : '',
    p.banos != null ? `${p.banos} baños` : '',
    p.area_m2 != null ? `${p.area_m2} m²` : '',
    p.estrato != null ? `estrato ${p.estrato}` : '',
    p.parqueaderos ? `${p.parqueaderos} parqueaderos` : '',
  ].filter(Boolean).join(', ')
  return [
    p.titulo.trim(),
    `${p.tipo_inmueble} en ${p.operacion}${lugar ? ` en ${lugar}` : ''}.`,
    rasgos ? `${rasgos}.` : '',
    (p.descripcion ?? '').trim(),
  ].filter(Boolean).join('\n')
}
