// Ollama falso para la CI (GitHub Actions no tiene GPU, y bajar ~6 GB de
// modelos en cada ejecución la haría lenta y frágil).
//
// Responde la misma API que usa la app, en el mismo puerto que el Ollama real:
//   POST /api/embed                 embeddings deterministas de 1024 dimensiones
//   POST /v1/chat/completions       respuesta fija del asistente
//   GET  /api/tags                  comprobación de salud
//
// Los embeddings son "feature hashing" de las palabras: dos textos que
// comparten palabras se parecen, así que la búsqueda semántica y el RAG
// devuelven resultados con sentido sin un modelo real. La CI comprueba la
// INTEGRACIÓN (colas, worker, RAG, WebSocket, navegador); la calidad del modelo
// se comprueba en local con Ollama de verdad.
//
// Uso: node scripts/ollama-falso.mjs   (puerto: OLLAMA_PUERTO_FALSO o 56334)
import { createHash } from 'node:crypto'
import { createServer } from 'node:http'

const PUERTO = Number(process.env.OLLAMA_PUERTO_FALSO ?? 56334)
const DIMENSION = 1024
const MAXIMO_CUERPO = 1024 * 1024

export const RESPUESTA_ASISTENTE =
  'Hola, soy el asistente virtual de esta propiedad (respuesta de prueba de la CI). ' +
  'Con gusto te ayudo con tus dudas y a coordinar una visita.'

export function embeddingFalso(texto) {
  const vector = new Array(DIMENSION).fill(0)
  const palabras = String(texto).toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '')
    .split(/[^a-z0-9ñ]+/).filter((p) => p.length > 1)
  for (const palabra of palabras) {
    const h = createHash('sha256').update(palabra).digest()
    vector[h.readUInt16BE(0) % DIMENSION] += h[2] & 1 ? 1 : -1
  }
  const norma = Math.hypot(...vector) || 1
  // Sin palabras, un vector unitario fijo (el coseno exige norma > 0).
  if (norma === 1 && vector.every((x) => x === 0)) vector[0] = 1
  return vector.map((x) => x / norma)
}

function leerCuerpo(peticion) {
  return new Promise((resolver, rechazar) => {
    let total = 0
    const partes = []
    peticion.on('data', (parte) => {
      total += parte.length
      if (total > MAXIMO_CUERPO) { rechazar(new Error('cuerpo demasiado grande')); peticion.destroy() }
      else partes.push(parte)
    })
    peticion.on('end', () => resolver(Buffer.concat(partes).toString('utf8')))
    peticion.on('error', rechazar)
  })
}

function responder(res, estado, cuerpo) {
  res.writeHead(estado, { 'Content-Type': 'application/json' })
  res.end(JSON.stringify(cuerpo))
}

const servidor = createServer(async (peticion, res) => {
  try {
    if (peticion.method === 'GET' && peticion.url === '/api/tags') {
      return responder(res, 200, { models: [{ name: 'falso' }] })
    }
    if (peticion.method !== 'POST') return responder(res, 405, { error: 'método no permitido' })
    const cuerpo = JSON.parse((await leerCuerpo(peticion)) || '{}')

    if (peticion.url === '/api/embed') {
      const entradas = Array.isArray(cuerpo.input) ? cuerpo.input : [cuerpo.input]
      return responder(res, 200, { model: cuerpo.model, embeddings: entradas.map(embeddingFalso) })
    }
    if (peticion.url === '/v1/chat/completions') {
      return responder(res, 200, {
        id: 'falso', object: 'chat.completion', model: cuerpo.model,
        choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: RESPUESTA_ASISTENTE } }],
        usage: { prompt_tokens: 10, completion_tokens: 20, total_tokens: 30 },
      })
    }
    return responder(res, 404, { error: 'ruta desconocida' })
  } catch {
    return responder(res, 400, { error: 'petición inválida' })
  }
})

servidor.listen(PUERTO, '127.0.0.1', () => {
  console.log(`[ollama-falso] escuchando en http://127.0.0.1:${PUERTO}`)
})
