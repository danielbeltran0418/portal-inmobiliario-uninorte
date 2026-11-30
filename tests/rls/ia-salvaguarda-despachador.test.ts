import { vi } from 'vitest'
vi.mock('server-only', () => ({}))

// El despachador guarda la respuesta del modelo SOLO si pasa la salvaguarda
// (src/lib/ia/salvaguarda.ts): una respuesta con alternativas inventadas se
// cambia por RESPUESTA_SEGURA antes de llegar a mensajes_ia.
const respuestaModelo = { texto: '' }
vi.mock('@/lib/ia/cliente', () => ({
  ejecutarInferenciaIA: async () => ({
    texto: respuestaModelo.texto,
    tool_calls: [],
    tokens: { prompt_tokens: 10, completion_tokens: 20 },
    modeloUtilizado: 'qwen2.5:7b',
  }),
}))
vi.mock('@/lib/rag/contexto', () => ({
  recuperarContexto: async () => ({ conocimiento: [], alternativas: [] }),
}))

import { describe, it, expect } from 'vitest'
import { clienteAdmin } from './ayudantes'
import { crearVendedorConPropiedad, crearCompradorConLead } from './ayudantes-citas'
import { procesarLeadIndividual } from '@/lib/ia/despachador'
import { RESPUESTA_SEGURA } from '@/lib/ia/salvaguarda'

async function respuestaGuardada(conversacionId: string): Promise<string> {
  const { data, error } = await clienteAdmin()
    .from('mensajes_ia')
    .select('contenido')
    .eq('conversacion_id', conversacionId)
    .eq('emisor', 'agente_ia')
    .single()
  expect(error).toBeNull()
  return data!.contenido as string
}

describe('salvaguarda en el despachador de IA', () => {
  it('una respuesta con propiedades inventadas se guarda como RESPUESTA_SEGURA; una veraz pasa igual (caso positivo)', async () => {
    const vendedor = await crearVendedorConPropiedad()

    respuestaModelo.texto = 'Mira estas: **Apartamento moderno** $300.000.000 - [Ver propiedad](#) y **Apartamento familiar** $320.000.000 - [Ver propiedad](#)'
    const inventada = await procesarLeadIndividual((await crearCompradorConLead(vendedor, 'nuevo')).leadId)
    expect(inventada?.respuestaAgente).toBe(RESPUESTA_SEGURA)
    expect(await respuestaGuardada(inventada!.conversacionId)).toBe(RESPUESTA_SEGURA)

    respuestaModelo.texto = 'Hola, con gusto te ayudo con esta propiedad. ¿Quieres coordinar una visita?'
    const veraz = await procesarLeadIndividual((await crearCompradorConLead(vendedor, 'nuevo')).leadId)
    expect(veraz?.respuestaAgente).toBe(respuestaModelo.texto)
    expect(await respuestaGuardada(veraz!.conversacionId)).toBe(respuestaModelo.texto)
  })
})
