import { describe, it, expect, vi, beforeEach } from 'vitest'

vi.mock('server-only', () => ({}))

const actualizaciones: { tabla: string; datos: Record<string, unknown> }[] = []
let estadoActual = 'activa'

vi.mock('@/lib/supabase/cliente-admin', () => ({
  crearClienteAdmin: () => ({
    from: (tabla: string) => ({
      select: () => ({
        eq: () => ({
          single: async () => ({
            data: { id: 'conv-1', lead_id: 'lead-1', comprador_id: 'c-1', vendedor_id: 'v-1', estado_conversacion: estadoActual },
            error: null,
          }),
        }),
      }),
      update: (datos: Record<string, unknown>) => {
        actualizaciones.push({ tabla, datos })
        return { eq: async () => ({ error: null }) }
      },
    }),
    rpc: async () => ({ error: null }),
  }),
}))

const { calificarLeadConversacion } = await import('@/lib/ia/calificacion')

const estadoGuardado = () => actualizaciones.find((a) => a.tabla === 'conversaciones_ia')?.datos.estado_conversacion

describe('calificarLeadConversacion', () => {
  beforeEach(() => {
    actualizaciones.length = 0
  })

  it.each(['cita_propuesta', 'cita_confirmada'])(
    'con la conversación en %s no pisa el estado (el vendedor perdía la visita por confirmar)',
    async (estado) => {
      estadoActual = estado
      await calificarLeadConversacion('conv-1', 'aceptado', 'Quiere visitar')
      expect(estadoGuardado()).toBe(estado)
    },
  )

  it('sin visita en curso sí pasa a calificada o cerrada (caso positivo)', async () => {
    estadoActual = 'activa'
    await calificarLeadConversacion('conv-1', 'aceptado', 'Interés real')
    expect(estadoGuardado()).toBe('calificada')

    actualizaciones.length = 0
    await calificarLeadConversacion('conv-1', 'descartado', 'Spam')
    expect(estadoGuardado()).toBe('cerrada')
  })
})
