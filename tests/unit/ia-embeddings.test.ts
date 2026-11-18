import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

vi.mock('server-only', () => ({}))

import {
  aLiteralVector,
  calcularEmbedding,
  calcularEmbeddings,
  DIMENSION_EMBEDDING,
} from '@/lib/ia/embeddings'
import { ErrorIA } from '@/lib/ia/tipos'

function vector(valor = 0.1, dimension = DIMENSION_EMBEDDING): number[] {
  return Array.from({ length: dimension }, () => valor)
}

function respuestaOk(cuerpo: unknown) {
  return { ok: true, status: 200, json: async () => cuerpo }
}

function cuerpoEnviado(fetchMock: ReturnType<typeof vi.fn>): { model: string; input: string[] } {
  const init = fetchMock.mock.calls[0][1] as { body: string }
  return JSON.parse(init.body) as { model: string; input: string[] }
}

describe('embeddings con Ollama', () => {
  const entornoOriginal = { ...process.env }

  beforeEach(() => {
    process.env = { ...entornoOriginal }
    delete process.env.OLLAMA_URL
    delete process.env.OLLAMA_MODELO_EMBEDDINGS
    process.env.OLLAMA_URL = 'http://ollama.local:11434'
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    process.env = { ...entornoOriginal }
  })

  it('hace POST a /api/embed con el modelo por defecto bge-m3 y los textos como input', async () => {
    const fetchMock = vi.fn().mockResolvedValue(respuestaOk({ embeddings: [vector(0.2)] }))
    vi.stubGlobal('fetch', fetchMock)

    const vectores = await calcularEmbeddings(['casa en Riomar'])

    expect(fetchMock.mock.calls[0][0]).toBe('http://ollama.local:11434/api/embed')
    const init = fetchMock.mock.calls[0][1] as { method: string }
    expect(init.method).toBe('POST')
    expect(cuerpoEnviado(fetchMock)).toEqual({ model: 'bge-m3', input: ['casa en Riomar'] })
    expect(vectores).toHaveLength(1)
    expect(vectores[0]).toHaveLength(DIMENSION_EMBEDDING)
  })

  it('usa OLLAMA_MODELO_EMBEDDINGS cuando está definido', async () => {
    process.env.OLLAMA_MODELO_EMBEDDINGS = 'otro-embedding'
    const fetchMock = vi.fn().mockResolvedValue(respuestaOk({ embeddings: [vector()] }))
    vi.stubGlobal('fetch', fetchMock)

    await calcularEmbeddings(['texto'])

    expect(cuerpoEnviado(fetchMock).model).toBe('otro-embedding')
  })

  it('una lista vacía devuelve [] sin llamar a fetch', async () => {
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)

    await expect(calcularEmbeddings([])).resolves.toEqual([])
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('más de 32 textos lanza IA001 sin llamar a fetch; exactamente 32 sí se envía', async () => {
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)

    const demasiados = Array.from({ length: 33 }, (_, i) => `texto ${i}`)
    await expect(calcularEmbeddings(demasiados)).rejects.toMatchObject({ codigo: 'IA001' })
    await expect(calcularEmbeddings(demasiados)).rejects.toBeInstanceOf(ErrorIA)
    expect(fetchMock).not.toHaveBeenCalled()

    const justos = Array.from({ length: 32 }, (_, i) => `texto ${i}`)
    fetchMock.mockResolvedValue(respuestaOk({ embeddings: justos.map(() => vector()) }))
    const vectores = await calcularEmbeddings(justos)
    expect(vectores).toHaveLength(32)
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('una dimensión distinta de 1024 lanza IA004', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(respuestaOk({ embeddings: [vector(0.1, 768)] })))

    await expect(calcularEmbeddings(['x'])).rejects.toMatchObject({ codigo: 'IA004' })
  })

  it('un número de vectores distinto del de textos lanza IA004', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(respuestaOk({ embeddings: [vector(), vector()] })))

    await expect(calcularEmbeddings(['uno'])).rejects.toMatchObject({ codigo: 'IA004' })
  })

  it('valores NaN o infinitos en el vector lanzan IA004', async () => {
    const conNaN = vector()
    conNaN[10] = Number.NaN
    vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(respuestaOk({ embeddings: [conNaN] })))
    await expect(calcularEmbeddings(['x'])).rejects.toMatchObject({ codigo: 'IA004' })

    const conInfinito = vector()
    conInfinito[0] = Number.POSITIVE_INFINITY
    vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(respuestaOk({ embeddings: [conInfinito] })))
    await expect(calcularEmbeddings(['x'])).rejects.toMatchObject({ codigo: 'IA004' })
  })

  it('una respuesta HTTP no ok lanza IA004', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 503, json: async () => ({}) }))

    await expect(calcularEmbeddings(['x'])).rejects.toMatchObject({ codigo: 'IA004' })
  })

  it('un fetch que rechaza lanza IA004', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('fetch failed')))

    await expect(calcularEmbeddings(['x'])).rejects.toMatchObject({ codigo: 'IA004' })
  })

  it('calcularEmbedding devuelve el único vector de la respuesta', async () => {
    const esperado = vector(0.3)
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(respuestaOk({ embeddings: [esperado] })))

    await expect(calcularEmbedding('texto')).resolves.toEqual(esperado)
  })

  it('aLiteralVector produce el literal de pgvector', () => {
    expect(aLiteralVector([1, 2.5])).toBe('[1,2.5]')
    expect(aLiteralVector([])).toBe('[]')
  })

  it('corta cada texto a 6000 caracteres antes de enviarlo', async () => {
    const fetchMock = vi.fn().mockResolvedValue(respuestaOk({ embeddings: [vector()] }))
    vi.stubGlobal('fetch', fetchMock)

    await calcularEmbeddings(['a'.repeat(7000)])

    const [enviado] = cuerpoEnviado(fetchMock).input
    expect(enviado).toHaveLength(6000)
    expect(enviado).toBe('a'.repeat(6000))
  })
})
