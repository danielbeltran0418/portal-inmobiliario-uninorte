import { describe, it, expect, vi, beforeEach } from 'vitest'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

vi.mock('server-only', () => ({}))
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }))

const mockGetUser = vi.fn()
const mockFrom = vi.fn()
const mockAdminFrom = vi.fn()
const mockVerificarLimites = vi.fn()

vi.mock('@/lib/supabase/cliente-servidor', () => ({
  crearClienteServidor: async () => ({
    auth: { getUser: mockGetUser },
    from: mockFrom,
  }),
}))

vi.mock('@/lib/supabase/cliente-admin', () => ({
  crearClienteAdmin: () => ({
    from: mockAdminFrom,
  }),
}))

vi.mock('@/lib/ia/limites', () => ({
  registrarMensajeComprador: (...args: unknown[]) => mockVerificarLimites(...args),
  MENSAJE_CONCURRENCIA: 'Ya tienes 3 conversaciones activas con el asistente en las últimas 24 horas.',
}))

vi.mock('@/lib/ia/cliente', () => ({
  ejecutarInferenciaIA: vi.fn().mockResolvedValue({
    texto: 'Hola, con gusto te respondo.',
    tool_calls: [],
    tokens: { prompt_tokens: 10, completion_tokens: 10, total_tokens: 20 },
    modeloUtilizado: 'gpt-5.6-luna',
  }),
}))

const { ChatLeadIA } = await import('@/components/mi-cuenta/chat-lead-ia')
const { enviarMensajeComprador } = await import(
  '@/app/(comprador)/mi-cuenta/solicitudes/acciones-ia'
)

describe('Chat Interactivo del Comprador IA', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  describe('Renderizado de Componente ChatLeadIA', () => {
    it('1. renderiza el boton de consulta y el conteo de mensajes', () => {
      const mensajes = [
        { id: '1', emisor: 'comprador', contenido: '¿Tiene balcón?', creado_en: new Date().toISOString() },
        { id: '2', emisor: 'agente_ia', contenido: 'Sí, tiene un balcón amplio con vista al parque.', creado_en: new Date().toISOString() },
      ]
      const markup = renderToStaticMarkup(
        createElement(ChatLeadIA, {
          conversacionId: 'conv-123',
          mensajesIniciales: mensajes,
        }),
      )
      expect(markup).toContain('data-testid="chat-lead-ia"')
      expect(markup).toContain('Consultar dudas con el asistente virtual')
      expect(markup).toContain('2 msgs')
    })

    it('1b. con la propiedad no disponible muestra el aviso y no la caja de texto (positivo: disponible sí la muestra)', () => {
      const mensajes = [{ id: '1', emisor: 'comprador', contenido: 'Hola', creado_en: new Date().toISOString() }]
      const cerrado = renderToStaticMarkup(
        createElement(ChatLeadIA, { conversacionId: 'c', mensajesIniciales: mensajes, abiertoInicial: true, propiedadDisponible: false }),
      )
      expect(cerrado).toContain('data-testid="chat-propiedad-no-disponible"')
      expect(cerrado).not.toContain('data-testid="input-mensaje-chat"')
      const abierto = renderToStaticMarkup(
        createElement(ChatLeadIA, { conversacionId: 'c', mensajesIniciales: mensajes, abiertoInicial: true }),
      )
      expect(abierto).toContain('data-testid="input-mensaje-chat"')
    })
  })

  describe('Server Action enviarMensajeComprador', () => {
    it('2. bloquea el envio si la conversacion supero el limite de 10 turnos', async () => {
      mockGetUser.mockResolvedValue({ data: { user: { id: 'comprador-1' } } })
      mockFrom.mockReturnValue({
        select: () => ({
          eq: () => ({
            eq: () => ({
              maybeSingle: async () => ({
                data: { id: 'conv-1', comprador_id: 'comprador-1', vendedor_id: 'vendedor-1' },
                error: null,
              }),
            }),
          }),
        }),
      })

      const errTope = new Error('Límite de 10 turnos excedido')
      ;(errTope as { codigo?: string }).codigo = 'IA_TOPE_TURNOS'
      mockVerificarLimites.mockRejectedValue(errTope)

      const res = await enviarMensajeComprador('conv-1', '¿Sigue disponible?')
      expect(res.ok).toBe(false)
      expect(res.codigo).toBe('IA_TOPE_TURNOS')
      expect(res.error).toContain('límite')
    })

    it('2b. el tope de tokens llega al comprador como mensaje propio, sin el código interno entre corchetes', async () => {
      mockGetUser.mockResolvedValue({ data: { user: { id: 'comprador-1' } } })
      mockFrom.mockReturnValue({
        select: () => ({
          eq: () => ({
            eq: () => ({
              maybeSingle: async () => ({
                data: { id: 'conv-1', comprador_id: 'comprador-1', vendedor_id: 'vendedor-1' },
                error: null,
              }),
            }),
          }),
        }),
      })
      // Como lo lanza ErrorLimiteAbuso: "[IA_TOPE_TOKENS] ...". El comprador veía el corchete.
      const errTope = new Error('[IA_TOPE_TOKENS] Presupuesto máximo de tokens superado para esta conversación.')
      ;(errTope as { codigo?: string }).codigo = 'IA_TOPE_TOKENS'
      mockVerificarLimites.mockRejectedValue(errTope)

      const res = await enviarMensajeComprador('conv-1', '¿Sigue disponible?')
      expect(res.ok).toBe(false)
      expect(res.codigo).toBe('IA_TOPE_TOKENS')
      expect(res.error).not.toMatch(/\[|tokens/i)
      expect(res.error).toMatch(/propietario/)
    })

    it('3. maneja error 429 retornando mensaje de espera para el usuario', async () => {
      mockGetUser.mockResolvedValue({ data: { user: { id: 'comprador-1' } } })
      mockFrom.mockReturnValue({
        select: () => ({
          eq: () => ({
            eq: () => ({
              maybeSingle: async () => ({
                data: { id: 'conv-1', comprador_id: 'comprador-1', vendedor_id: 'vendedor-1' },
                error: null,
              }),
            }),
          }),
        }),
      })

      const errRateLimit = new Error('Demasiadas peticiones')
      ;(errRateLimit as { status?: number }).status = 429
      mockVerificarLimites.mockRejectedValue(errRateLimit)

      const res = await enviarMensajeComprador('conv-1', 'Hola')
      expect(res.ok).toBe(false)
      expect(res.status).toBe(429)
      expect(res.error).toBe('Por favor espera un momento antes de enviar otro mensaje.')
    })

    it('3b. con la propiedad vendida (RLS no la deja leer) no registra el mensaje ni llama a la IA; positivo: publicada sí pasa', async () => {
      mockGetUser.mockResolvedValue({ data: { user: { id: 'comprador-1' } } })
      const filtrosPropiedad: [string, unknown][] = []
      let propiedadVisible: { id: string } | null = null
      mockFrom.mockImplementation((tabla: string) => {
        if (tabla === 'propiedades') {
          const cadena = {
            select: () => cadena,
            eq: (columna: string, valor: unknown) => {
              filtrosPropiedad.push([columna, valor])
              return cadena
            },
            maybeSingle: async () => ({ data: propiedadVisible, error: null }),
          }
          return cadena
        }
        return {
          select: () => ({
            eq: () => ({
              eq: () => ({
                maybeSingle: async () => ({
                  data: { id: 'conv-1', comprador_id: 'comprador-1', vendedor_id: 'vendedor-1', propiedad_id: 'prop-1' },
                  error: null,
                }),
              }),
            }),
          }),
        }
      })

      const res = await enviarMensajeComprador('conv-1', '¿Puedo ir el lunes?')
      expect(res.ok).toBe(false)
      expect(res.codigo).toBe('PROPIEDAD_NO_DISPONIBLE')
      expect(res.error).toMatch(/ya no está disponible/)
      // Se pide SOLO la publicada: por eso una vendida llega como null.
      expect(filtrosPropiedad).toEqual([['id', 'prop-1'], ['estado', 'publicada']])
      expect(mockVerificarLimites).not.toHaveBeenCalled()
      expect(mockAdminFrom).not.toHaveBeenCalled()

      propiedadVisible = { id: 'prop-1' }
      const errTope = new Error('Límite de 10 turnos excedido')
      ;(errTope as { codigo?: string }).codigo = 'IA_TOPE_TURNOS'
      mockVerificarLimites.mockRejectedValue(errTope)
      const publicada = await enviarMensajeComprador('conv-1', '¿Puedo ir el lunes?')
      expect(mockVerificarLimites).toHaveBeenCalledTimes(1)
      expect(publicada.codigo).toBe('IA_TOPE_TURNOS')
    })

    it('4. rechaza en el servidor un mensaje de mas de 500 caracteres sin llamar a la IA', async () => {
      mockGetUser.mockResolvedValue({ data: { user: { id: 'comprador-1' } } })

      const res = await enviarMensajeComprador('conv-1', 'a'.repeat(501))
      expect(res.ok).toBe(false)
      expect(res.error).toContain('500 caracteres')
      expect(mockFrom).not.toHaveBeenCalled()
      expect(mockVerificarLimites).not.toHaveBeenCalled()
      expect(mockAdminFrom).not.toHaveBeenCalled()
    })

    it('5. no expone al navegador un error interno que no sea de limite', async () => {
      mockGetUser.mockResolvedValue({ data: { user: { id: 'comprador-1' } } })
      mockFrom.mockReturnValue({
        select: () => ({
          eq: () => ({
            eq: () => ({
              maybeSingle: async () => ({
                data: { id: 'conv-1', comprador_id: 'comprador-1', vendedor_id: 'vendedor-1' },
                error: null,
              }),
            }),
          }),
        }),
      })
      mockVerificarLimites.mockRejectedValue(
        new Error('Error al consultar mensajes_ia: relation "x" does not exist'),
      )
      const consola = vi.spyOn(console, 'error').mockImplementation(() => {})

      const res = await enviarMensajeComprador('conv-1', 'Hola')
      expect(res.ok).toBe(false)
      expect(res.error).not.toContain('mensajes_ia')
      consola.mockRestore()
    })

    it('6. [CN-013] el mensaje se registra con la llamada atomica y nunca con un insert aparte', async () => {
      mockGetUser.mockResolvedValue({ data: { user: { id: 'comprador-1' } } })
      mockFrom.mockReturnValue({
        select: () => ({
          eq: () => ({
            eq: () => ({
              maybeSingle: async () => ({
                data: { id: 'conv-1', comprador_id: 'comprador-1', vendedor_id: 'vendedor-1', propiedad_id: 'p1' },
                error: null,
              }),
            }),
          }),
        }),
      })
      mockVerificarLimites.mockResolvedValue(undefined)
      const insert = vi.fn().mockResolvedValue({ error: null })
      const consulta = {
        select: () => consulta,
        eq: () => consulta,
        order: async () => ({ data: [], error: null }),
        single: async () => ({ data: null, error: null }),
        insert,
      }
      mockAdminFrom.mockReturnValue(consulta)

      await enviarMensajeComprador('conv-1', '  ¿Tiene parqueadero?  ')
      expect(mockVerificarLimites).toHaveBeenCalledWith('conv-1', 'comprador-1', '¿Tiene parqueadero?')
      const emisores = insert.mock.calls.map(([fila]) => (fila as { emisor: string }).emisor)
      expect(emisores).not.toContain('comprador')
    })

    it('7. con la cuarta conversacion en pausa explica el motivo, no "espera un momento"', async () => {
      mockGetUser.mockResolvedValue({ data: { user: { id: 'comprador-1' } } })
      mockFrom.mockReturnValue({
        select: () => ({ eq: () => ({ eq: () => ({ maybeSingle: async () => ({
          data: { id: 'conv-4', comprador_id: 'comprador-1', vendedor_id: 'vendedor-1' }, error: null,
        }) }) }) }),
      })
      const err = Object.assign(new Error('x'), { codigo: 'IA_CONCURRENCIA', status: 429 })
      mockVerificarLimites.mockRejectedValue(err)

      const res = await enviarMensajeComprador('conv-4', 'Hola')
      expect(res.ok).toBe(false)
      expect(res.codigo).toBe('IA_CONCURRENCIA')
      expect(res.error).toMatch(/3 conversaciones activas/)
    })
  })
})
