import { describe, expect, it, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { createElement } from 'react'

vi.mock('@/app/(comprador)/mi-cuenta/solicitudes/acciones-ia', () => ({ enviarMensajeComprador: vi.fn() }))
const { ChatLeadIA } = await import('@/components/mi-cuenta/chat-lead-ia')

// El primer mensaje (el del formulario de contacto) lo responde el worker en
// segundo plano. Sin indicador, el comprador veía su mensaje sin respuesta
// durante varios segundos y escribía otra vez: el asistente contestaba dos.

const AGENTE = { id: 'a1', emisor: 'agente_ia', contenido: 'Hola, ¿en qué te ayudo?', creado_en: '2026-11-24T18:00:00Z' }
const COMPRADOR = { id: 'c1', emisor: 'comprador', contenido: '¿Qué horarios tienen?', creado_en: '2026-11-24T18:01:00Z' }

const pintar = (mensajes: object[]) =>
  renderToStaticMarkup(
    createElement(ChatLeadIA, { conversacionId: 'c1', mensajesIniciales: mensajes as never, abiertoInicial: true }),
  )

describe('ChatLeadIA: esperando la respuesta del asistente', () => {
  it('si el último mensaje es del comprador, muestra que el asistente está escribiendo y bloquea el envío', () => {
    const html = pintar([COMPRADOR])
    expect(html).toContain('data-testid="asistente-escribiendo"')
    expect(html).toMatch(/<input[^>]*disabled=""[^>]*data-testid="input-mensaje-chat"|<input[^>]*data-testid="input-mensaje-chat"[^>]*disabled=""/)
  })

  it('con la respuesta ya en el historial no muestra el indicador y deja escribir (caso positivo)', () => {
    const html = pintar([COMPRADOR, AGENTE])
    expect(html).not.toContain('data-testid="asistente-escribiendo"')
    expect(html).not.toMatch(/<input[^>]*disabled=""/)
  })
})
