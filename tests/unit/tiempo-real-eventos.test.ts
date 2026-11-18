import { describe, it, expect } from 'vitest'
import { esquemaEvento, esquemaMensajeCliente, MAXIMO_DESTINATARIOS } from '@/lib/tiempo-real/eventos'

const UUID = '0b8e6f0e-3c2a-4d5e-9f10-1a2b3c4d5e6f'
const OTRO_UUID = '7c1d2e3f-4a5b-4c6d-8e7f-9a0b1c2d3e4f'

/** Genera `n` uuids válidos y distintos. */
function uuids(n: number): string[] {
  return Array.from({ length: n }, (_, i) => `0b8e6f0e-3c2a-4d5e-9f10-${String(i + 1).padStart(12, '0')}`)
}

function eventoValido(sobrescribir: Record<string, unknown> = {}) {
  return {
    tipo: 'conversacion.actualizada',
    destinatarios: [UUID, OTRO_UUID],
    datos: { leadId: UUID, conversacionId: OTRO_UUID },
    ...sobrescribir,
  }
}

describe('esquema de eventos en tiempo real', () => {
  describe('esquemaEvento (lo que viaja por RabbitMQ)', () => {
    it('acepta un evento válido', () => {
      expect(esquemaEvento.safeParse(eventoValido()).success).toBe(true)
    })

    it('rechaza un tipo de evento desconocido (y acepta el conocido)', () => {
      expect(esquemaEvento.safeParse(eventoValido()).success).toBe(true)
      expect(esquemaEvento.safeParse(eventoValido({ tipo: 'pago.confirmado' })).success).toBe(false)
    })

    it('rechaza destinatarios vacío (y acepta uno con un destinatario)', () => {
      expect(esquemaEvento.safeParse(eventoValido({ destinatarios: [UUID] })).success).toBe(true)
      expect(esquemaEvento.safeParse(eventoValido({ destinatarios: [] })).success).toBe(false)
    })

    it('acepta exactamente MAXIMO_DESTINATARIOS y rechaza uno más', () => {
      expect(esquemaEvento.safeParse(eventoValido({ destinatarios: uuids(MAXIMO_DESTINATARIOS) })).success).toBe(true)
      expect(esquemaEvento.safeParse(eventoValido({ destinatarios: uuids(MAXIMO_DESTINATARIOS + 1) })).success).toBe(false)
    })

    it('rechaza un destinatario que no es uuid (y acepta uno válido)', () => {
      expect(esquemaEvento.safeParse(eventoValido({ destinatarios: [UUID] })).success).toBe(true)
      expect(esquemaEvento.safeParse(eventoValido({ destinatarios: ['no-es-un-uuid'] })).success).toBe(false)
    })

    it('rechaza claves extra dentro de datos (y acepta datos sin claves extra)', () => {
      expect(esquemaEvento.safeParse(eventoValido({ datos: { leadId: UUID } })).success).toBe(true)
      expect(esquemaEvento.safeParse(eventoValido({ datos: { leadId: UUID, email: 'x@ejemplo.com' } })).success).toBe(false)
    })

    it('rechaza claves extra en la raíz (y acepta el evento sin ellas)', () => {
      expect(esquemaEvento.safeParse(eventoValido()).success).toBe(true)
      expect(esquemaEvento.safeParse(eventoValido({ contenido: 'secreto' })).success).toBe(false)
    })
  })

  describe('esquemaMensajeCliente (lo que recibe el navegador)', () => {
    it('acepta el latido', () => {
      expect(esquemaMensajeCliente.safeParse({ tipo: 'latido' }).success).toBe(true)
    })

    it('acepta un evento sin destinatarios (y rechaza uno que los trae)', () => {
      const sinDestinatarios = { tipo: 'conversacion.actualizada', datos: { conversacionId: UUID } }

      expect(esquemaMensajeCliente.safeParse(sinDestinatarios).success).toBe(true)
      expect(esquemaMensajeCliente.safeParse({ ...sinDestinatarios, destinatarios: [UUID] }).success).toBe(false)
    })
  })
})
