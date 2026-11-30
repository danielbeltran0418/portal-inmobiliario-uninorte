import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

vi.mock('server-only', () => ({}))

import { ejecutarInferenciaIA } from '@/lib/ia/cliente'
import { ErrorIA, type DefinicionHerramienta, type MensajeHistorial } from '@/lib/ia/tipos'

const MENSAJES: MensajeHistorial[] = [
  { rol: 'system', contenido: 'Eres el asistente de la propiedad.' },
  { rol: 'user', contenido: '¿Tiene parqueadero?' },
]

const HERRAMIENTA: DefinicionHerramienta = {
  type: 'function',
  function: {
    name: 'consultar_disponibilidad',
    description: 'Consulta franjas libres',
    parameters: { type: 'object', properties: {} },
  },
}

function respuestaOk(cuerpo: unknown) {
  return { ok: true, status: 200, json: async () => cuerpo }
}

function cuerpoEnviado(fetchMock: ReturnType<typeof vi.fn>): Record<string, unknown> {
  const init = fetchMock.mock.calls[0][1] as { body: string }
  return JSON.parse(init.body) as Record<string, unknown>
}

describe('ejecutarInferenciaIA (Ollama)', () => {
  const entornoOriginal = { ...process.env }

  beforeEach(() => {
    process.env = { ...entornoOriginal }
    delete process.env.OLLAMA_URL
    delete process.env.OLLAMA_MODELO_CHAT
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    process.env = { ...entornoOriginal }
  })

  it('llama a /v1/chat/completions con el modelo del entorno, stream false y max_tokens', async () => {
    process.env.OLLAMA_URL = 'http://ollama.local:11434'
    process.env.OLLAMA_MODELO_CHAT = 'modelo-propio:3b'
    const fetchMock = vi.fn().mockResolvedValue(respuestaOk({ choices: [{ message: { content: 'Hola' } }] }))
    vi.stubGlobal('fetch', fetchMock)

    await ejecutarInferenciaIA(MENSAJES)

    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(fetchMock.mock.calls[0][0]).toBe('http://ollama.local:11434/v1/chat/completions')
    const init = fetchMock.mock.calls[0][1] as { method: string; headers: Record<string, string> }
    expect(init.method).toBe('POST')
    expect(init.headers['Content-Type']).toBe('application/json')
    const cuerpo = cuerpoEnviado(fetchMock)
    expect(cuerpo.model).toBe('modelo-propio:3b')
    expect(cuerpo.stream).toBe(false)
    expect(cuerpo.max_tokens).toBe(1024)
    expect(cuerpo.messages).toEqual([
      { role: 'system', content: 'Eres el asistente de la propiedad.' },
      { role: 'user', content: '¿Tiene parqueadero?' },
    ])
  })

  it('usa qwen2.5:7b como modelo por defecto y quita la barra final de OLLAMA_URL', async () => {
    process.env.OLLAMA_URL = 'http://ollama.local:11434///'
    const fetchMock = vi.fn().mockResolvedValue(respuestaOk({ choices: [{ message: { content: 'ok' } }] }))
    vi.stubGlobal('fetch', fetchMock)

    const respuesta = await ejecutarInferenciaIA(MENSAJES)

    expect(fetchMock.mock.calls[0][0]).toBe('http://ollama.local:11434/v1/chat/completions')
    expect(cuerpoEnviado(fetchMock).model).toBe('qwen2.5:7b')
    expect(respuesta.modeloUtilizado).toBe('qwen2.5:7b')
  })

  it('no envía tools cuando no hay herramientas', async () => {
    process.env.OLLAMA_URL = 'http://ollama.local:11434'
    const fetchMock = vi.fn().mockResolvedValue(respuestaOk({ choices: [{ message: { content: 'ok' } }] }))
    vi.stubGlobal('fetch', fetchMock)

    await ejecutarInferenciaIA(MENSAJES, [])

    const cuerpo = cuerpoEnviado(fetchMock)
    expect(cuerpo).not.toHaveProperty('tools')
    expect(cuerpo).not.toHaveProperty('tool_choice')
  })

  it('envía tools y tool_choice auto cuando hay herramientas', async () => {
    process.env.OLLAMA_URL = 'http://ollama.local:11434'
    const fetchMock = vi.fn().mockResolvedValue(respuestaOk({ choices: [{ message: { content: 'ok' } }] }))
    vi.stubGlobal('fetch', fetchMock)

    await ejecutarInferenciaIA(MENSAJES, [HERRAMIENTA])

    const cuerpo = cuerpoEnviado(fetchMock)
    expect(cuerpo.tools).toEqual([HERRAMIENTA])
    expect(cuerpo.tool_choice).toBe('auto')
  })

  it('devuelve texto, tool_calls, tokens y proveedor ollama', async () => {
    process.env.OLLAMA_URL = 'http://ollama.local:11434'
    const llamada = {
      id: 'call_1',
      type: 'function',
      function: { name: 'proponer_cita', arguments: '{"inicio_iso":"2026-11-20T10:00:00-05:00"}' },
    }
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        respuestaOk({
          choices: [{ message: { content: 'Te propongo una cita.', tool_calls: [llamada] } }],
          usage: { prompt_tokens: 120, completion_tokens: 25, total_tokens: 145 },
        })
      )
    )

    const respuesta = await ejecutarInferenciaIA(MENSAJES, [HERRAMIENTA], { model: 'otro-modelo' })

    expect(respuesta).toEqual({
      texto: 'Te propongo una cita.',
      tool_calls: [llamada],
      tokens: { prompt_tokens: 120, completion_tokens: 25, total_tokens: 145 },
      modeloUtilizado: 'otro-modelo',
      proveedor: 'ollama',
    })
  })

  it('devuelve texto null cuando el contenido está vacío o son solo espacios', async () => {
    process.env.OLLAMA_URL = 'http://ollama.local:11434'
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValueOnce(respuestaOk({ choices: [{ message: { content: '   \n\t ' } }] }))
    )
    const conEspacios = await ejecutarInferenciaIA(MENSAJES)
    expect(conEspacios.texto).toBeNull()
    expect(conEspacios.tool_calls).toEqual([])

    vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(respuestaOk({ choices: [{ message: { content: '' } }] })))
    const vacio = await ejecutarInferenciaIA(MENSAJES)
    expect(vacio.texto).toBeNull()
  })

  it('HTTP 500 lanza ErrorIA IA004 sin incluir el cuerpo de la respuesta', async () => {
    process.env.OLLAMA_URL = 'http://ollama.local:11434'
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: false,
        status: 500,
        json: async () => ({ error: 'SECRETO del prompt del comprador' }),
      })
    )

    const error = await ejecutarInferenciaIA(MENSAJES).catch((e: unknown) => e)

    expect(error).toBeInstanceOf(ErrorIA)
    expect(error).toMatchObject({ codigo: 'IA004' })
    expect((error as Error).message).toContain('500')
    expect((error as Error).message).not.toContain('SECRETO')
  })

  it('un fetch que rechaza lanza ErrorIA IA004', async () => {
    process.env.OLLAMA_URL = 'http://ollama.local:11434'
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('fetch failed')))

    await expect(ejecutarInferenciaIA(MENSAJES)).rejects.toMatchObject({ codigo: 'IA004' })
    await expect(ejecutarInferenciaIA(MENSAJES)).rejects.toBeInstanceOf(ErrorIA)
  })

  it('OLLAMA_URL inválida lanza IA004 sin llamar a fetch; una válida sí llama', async () => {
    const fetchMock = vi.fn().mockResolvedValue(respuestaOk({ choices: [{ message: { content: 'ok' } }] }))
    vi.stubGlobal('fetch', fetchMock)

    process.env.OLLAMA_URL = 'ftp://x'
    await expect(ejecutarInferenciaIA(MENSAJES)).rejects.toMatchObject({ codigo: 'IA004' })

    process.env.OLLAMA_URL = 'http://x/a'
    await expect(ejecutarInferenciaIA(MENSAJES)).rejects.toMatchObject({ codigo: 'IA004' })
    expect(fetchMock).not.toHaveBeenCalled()

    process.env.OLLAMA_URL = 'http://x:11434'
    const respuesta = await ejecutarInferenciaIA(MENSAJES)
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(fetchMock.mock.calls[0][0]).toBe('http://x:11434/v1/chat/completions')
    expect(respuesta.texto).toBe('ok')
  })
})
