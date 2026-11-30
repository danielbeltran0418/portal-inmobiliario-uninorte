import { vi } from 'vitest'
vi.mock('server-only', () => ({}))

// El despachador EJECUTA las herramientas que pide el modelo, contra la base
// real: consultar_disponibilidad lee franjas_libres y proponer_cita deja la
// conversación en 'cita_propuesta'. Antes las pedía, nadie las ejecutaba y el
// comprador leía "Invocando la función consultar_disponibilidad...".
//
// El modelo se simula con un guion que reacciona a los resultados reales de
// las herramientas (toma la primera franja que devolvió la base).
import type { MensajeHistorial, RespuestaInferencia } from '@/lib/ia/tipos'

const guion = { inicioPedido: null as string | null }

// Salida estructurada, como la que Ollama impone con el esquema de conversar.ts.
function turno(t: object): RespuestaInferencia {
  return {
    texto: JSON.stringify(t),
    tool_calls: [],
    tokens: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
    modeloUtilizado: 'qwen2.5:7b',
    proveedor: 'ollama',
  }
}

vi.mock('@/lib/ia/cliente', () => ({
  ejecutarInferenciaIA: async (mensajes: MensajeHistorial[]) => {
    const resultados = mensajes.filter((m) => m.rol === 'user' && m.contenido.startsWith('[RESULTADO INTERNO'))
    if (resultados.length === 0) return turno({ accion: 'consultar_disponibilidad', mensaje: 'Sí, hay horarios.' })
    if (resultados.length === 1) {
      const json = resultados[0]!.contenido.slice(resultados[0]!.contenido.indexOf('\n') + 1)
      const { franjas } = JSON.parse(json) as { franjas: { inicio_iso: string }[] }
      return turno({ accion: 'proponer_cita', mensaje: '', inicio_iso: guion.inicioPedido ?? franjas[0]!.inicio_iso })
    }
    return turno({ accion: 'responder', mensaje: 'Listo, le envié tu solicitud al propietario.' })
  },
}))
vi.mock('@/lib/rag/contexto', () => ({
  recuperarContexto: async () => ({ conocimiento: [], alternativas: [] }),
}))

import { describe, it, expect } from 'vitest'
import { clienteAdmin } from './ayudantes'
import { crearVendedorConPropiedad, crearCompradorConLead, definirHorarioCompleto, franjasDe } from './ayudantes-citas'
import { procesarLeadIndividual } from '@/lib/ia/despachador'

async function estadoDe(conversacionId: string) {
  const { data, error } = await clienteAdmin()
    .from('conversaciones_ia')
    .select('estado_conversacion, franja_propuesta')
    .eq('id', conversacionId)
    .single()
  expect(error).toBeNull()
  return data!
}

describe('herramientas del asistente en el despachador (base real)', () => {
  it('consulta la disponibilidad REAL, propone la primera franja y guarda la respuesta final sin narrar la llamada', async () => {
    const vendedor = await crearVendedorConPropiedad()
    await definirHorarioCompleto(vendedor.id)
    const primera = (await franjasDe(vendedor.id))[0]!
    guion.inicioPedido = null

    const r = await procesarLeadIndividual((await crearCompradorConLead(vendedor, 'nuevo')).leadId)

    // Tras proponer, el texto lo escribe el código con la franja real (el
    // modelo leía la hora UTC del inicio_iso): no se pide otra respuesta.
    expect(r?.respuestaAgente).toMatch(/^Listo: tu solicitud de visita para el .+ ya le llegó al propietario\. Todavía no está confirmada/)
    const conv = await estadoDe(r!.conversacionId)
    expect(conv.estado_conversacion).toBe('cita_propuesta')
    expect(new Date(conv.franja_propuesta as string).getTime()).toBe(new Date(primera).getTime())

    const { data: mensaje } = await clienteAdmin()
      .from('mensajes_ia').select('contenido, tool_calls')
      .eq('conversacion_id', r!.conversacionId).eq('emisor', 'agente_ia').single()
    // Ni la narración ni el "mensaje" inventado de una acción llegan al comprador.
    expect(mensaje!.contenido).not.toMatch(/Invocando|consultar_disponibilidad|Sí, hay horarios/)
    const ejecutadas = JSON.parse(mensaje!.tool_calls as string) as { nombre: string }[]
    expect(ejecutadas.map((h) => h.nombre)).toEqual(['consultar_disponibilidad', 'proponer_cita'])
  })

  it('una franja que no está libre NO deja propuesta la cita (positivo: arriba, la libre sí)', async () => {
    const vendedor = await crearVendedorConPropiedad()
    await definirHorarioCompleto(vendedor.id)
    guion.inicioPedido = '2020-01-01T15:00:00Z'

    const r = await procesarLeadIndividual((await crearCompradorConLead(vendedor, 'nuevo')).leadId)

    expect((await estadoDe(r!.conversacionId)).estado_conversacion).toBe('activa')
    guion.inicioPedido = null
  })
})
