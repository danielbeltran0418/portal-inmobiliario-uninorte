import 'server-only'

/**
 * Salvaguarda determinista sobre la respuesta del modelo, antes de guardarla.
 *
 * El modelo local (qwen2.5:7b) inventa propiedades con precios y enlaces
 * falsos cuando el comprador pide alternativas y no hay una lista real, aunque
 * el prompt se lo prohíba. Esta función no depende de que el modelo obedezca:
 * todo enlace y todo precio de la respuesta tiene que salir de la ficha, de la
 * lista real de alternativas o del propio mensaje del comprador. Si no, la
 * respuesta entera se cambia por RESPUESTA_SEGURA.
 */

export const RESPUESTA_SEGURA =
  'No quiero darte datos que no estén confirmados en la publicación. Para ver otras opciones, ' +
  'usa el buscador del portal: ahí puedes filtrar por precio, barrio y habitaciones. Sobre esta ' +
  'propiedad, con gusto te ayudo con lo que figura en su ficha o a coordinar una visita.'

/** Precios de vivienda: de un millón de pesos en adelante. */
const PRECIO_MINIMO = 1_000_000

/** Destinos de enlaces en Markdown: [texto](destino). */
const PATRON_ENLACE_MARKDOWN = /\]\(([^)\s]*)\)/g
/** Rutas del portal escritas sueltas: /barrio/slug. */
const PATRON_RUTA_SUELTA = /(?<![\w/(])\/[a-z0-9-]+\/[a-z0-9-]+/gi
/** Marcadores de enlace sin destino: [enlace a la propiedad], [link]. */
const PATRON_MARCADOR = /\[(?:enlace|link)[^\]]*\]/i
/** Cifras con separadores de miles (300.000.000 / 300,000,000) o de 7+ dígitos seguidos. */
const PATRON_CIFRA = /\d{1,3}(?:[.,]\d{3}){2,}|\d{7,}/g

export interface DatosVerificacion {
  propiedad: { precio: number }
  alternativas: { ruta: string; precio: number }[]
  mensajeComprador: string
}

function cifras(texto: string): number[] {
  return (texto.match(PATRON_CIFRA) ?? [])
    .map((c) => Number(c.replace(/[.,]/g, '')))
    .filter((n) => n >= PRECIO_MINIMO)
}

function enlaces(texto: string): string[] {
  const markdown = [...texto.matchAll(PATRON_ENLACE_MARKDOWN)].map((m) => m[1] ?? '')
  const sinMarkdown = texto.replace(PATRON_ENLACE_MARKDOWN, '')
  return [...markdown, ...(sinMarkdown.match(PATRON_RUTA_SUELTA) ?? [])]
}

export function verificarRespuesta(
  texto: string,
  datos: DatosVerificacion,
): { texto: string; reemplazada: boolean } {
  const rutasPermitidas = new Set(datos.alternativas.map((a) => a.ruta))
  const preciosPermitidos = new Set([
    Math.round(datos.propiedad.precio),
    ...datos.alternativas.map((a) => Math.round(a.precio)),
    ...cifras(datos.mensajeComprador),
  ])

  const enlaceInventado = PATRON_MARCADOR.test(texto) || enlaces(texto).some((destino) => !rutasPermitidas.has(destino))
  const precioInventado = cifras(texto).some((cifra) => !preciosPermitidos.has(cifra))

  if (enlaceInventado || precioInventado) return { texto: RESPUESTA_SEGURA, reemplazada: true }
  return { texto, reemplazada: false }
}
