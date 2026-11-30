import { describe, it, expect, vi, beforeEach } from 'vitest'

vi.mock('server-only', () => ({}))
vi.mock('@/lib/ia/cliente', () => ({ ejecutarInferenciaIA: vi.fn() }))
vi.mock('@/lib/ia/agendamiento', () => ({
  obtenerFranjasLibresVendedor: vi.fn(),
  procesarSolicitudFranja: vi.fn(),
}))
vi.mock('@/lib/ia/calificacion', () => ({ calificarLeadConversacion: vi.fn() }))

import { ejecutarInferenciaIA } from '@/lib/ia/cliente'
import { obtenerFranjasLibresVendedor, procesarSolicitudFranja } from '@/lib/ia/agendamiento'
import { calificarLeadConversacion } from '@/lib/ia/calificacion'
import { ErrorIA, type LlamadaHerramienta, type MensajeHistorial, type RespuestaInferencia } from '@/lib/ia/tipos'
import {
  MAXIMO_RONDAS_HERRAMIENTAS,
  diaMencionado,
  ejecutarHerramienta,
  herramientasDeFila,
  turnoAnterior,
  horaMencionada,
  periodoMencionado,
  limpiarNarracionHerramientas,
  responderConHerramientas,
} from '@/lib/ia/conversar'

// El modelo responde con salida ESTRUCTURADA (Ollama la fuerza con un esquema
// JSON): {accion, mensaje, ...argumentos}. Con las llamadas nativas a
// herramientas, qwen2.5:7b deformaba la etiqueta <tool_call> ("lóg") y la
// llamada llegaba como texto roto al comprador.

const CONTEXTO = { conversacionId: 'conv-1', vendedorId: 'vendedor-1' }
const BASE: MensajeHistorial[] = [
  { rol: 'system', contenido: 'prompt' },
  { rol: 'user', contenido: '¿Qué horarios tienen disponibles?' },
]

function llamada(nombre: string, argumentos: object): LlamadaHerramienta {
  return { id: `id-${nombre}`, type: 'function', function: { name: nombre, arguments: JSON.stringify(argumentos) } }
}

function respuesta(texto: string | null): RespuestaInferencia {
  return {
    texto,
    tool_calls: [],
    tokens: { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120 },
    modeloUtilizado: 'qwen2.5:7b',
    proveedor: 'ollama',
  }
}
const turno = (t: object) => respuesta(JSON.stringify(t))

const inferir = vi.mocked(ejecutarInferenciaIA)

beforeEach(() => {
  vi.resetAllMocks()
})

describe('responderConHerramientas (salida estructurada)', () => {
  it('accion "responder": devuelve su mensaje en una sola ronda, y pide la salida con esquema', async () => {
    inferir.mockResolvedValueOnce(turno({ accion: 'responder', mensaje: '¡Hola! ¿En qué te ayudo?' }))

    const r = await responderConHerramientas(BASE, CONTEXTO)

    expect(r.texto).toBe('¡Hola! ¿En qué te ayudo?')
    expect(inferir).toHaveBeenCalledTimes(1)
    const opciones = inferir.mock.calls[0]![2]
    expect(opciones?.esquemaRespuesta).toMatchObject({ type: 'object', required: ['accion', 'mensaje'] })
    expect(r.herramientas).toEqual([])
  })

  it('EJECUTA consultar_disponibilidad con el día pedido, le pasa el resultado al modelo y responde con el texto final', async () => {
    vi.mocked(obtenerFranjasLibresVendedor).mockResolvedValue([{ inicio: '2026-12-01T21:00:00Z', fin: '2026-12-01T22:00:00Z' }])
    inferir
      // El "mensaje" de una acción que no es "responder" es inventado (el
      // modelo afirmaba que el martes estaba libre sin consultar): nunca se muestra.
      .mockResolvedValueOnce(turno({ accion: 'consultar_disponibilidad', mensaje: 'Sí, el martes está libre.', dia: 'martes' }))
      .mockResolvedValueOnce(turno({ accion: 'responder', mensaje: 'El martes 1 de diciembre a las 4:00 p. m. está libre. ¿Te la reservo?' }))

    const r = await responderConHerramientas(BASE, CONTEXTO)

    expect(r.texto).toBe('El martes 1 de diciembre a las 4:00 p. m. está libre. ¿Te la reservo?')
    expect(obtenerFranjasLibresVendedor).toHaveBeenCalledWith('vendedor-1', 14)
    const segunda = inferir.mock.calls[1]![0]
    const resultado = segunda.at(-1)!
    expect(resultado.rol).toBe('user')
    expect(resultado.contenido).toMatch(/RESULTADO INTERNO de consultar_disponibilidad/)
    expect(resultado.contenido).toMatch(/martes, 1 de diciembre, 4:00/)
    expect(r.herramientas.map((h) => h.nombre)).toEqual(['consultar_disponibilidad'])
    expect(r.herramientas[0]!.argumentos).toEqual({ dia: 'martes' })
    expect(r.tokens).toEqual({ entrada: 200, salida: 40 })
  })

  it('los argumentos vacíos del esquema ("" en dia, decision...) no se pasan a la herramienta', async () => {
    vi.mocked(obtenerFranjasLibresVendedor).mockResolvedValue([])
    inferir
      .mockResolvedValueOnce(turno({ accion: 'consultar_disponibilidad', mensaje: '', dia: '', inicio_iso: '', decision: '', razon: '' }))
      .mockResolvedValueOnce(turno({ accion: 'responder', mensaje: 'Por ahora no hay horarios libres.' }))

    const r = await responderConHerramientas(BASE, CONTEXTO)

    expect(r.herramientas[0]!.argumentos).toEqual({})
    expect(obtenerFranjasLibresVendedor).toHaveBeenCalledWith('vendedor-1', 14)
  })

  const accionesPermitidas = (llamadaN: number) =>
    (inferir.mock.calls[llamadaN]![2]?.esquemaRespuesta as { properties: { accion: { enum: string[] } } }).properties.accion.enum

  it('tras consultar, el esquema ya no admite volver a consultar (el modelo entraba en bucle y se desorientaba)', async () => {
    vi.mocked(obtenerFranjasLibresVendedor).mockResolvedValue([])
    inferir
      .mockResolvedValueOnce(turno({ accion: 'consultar_disponibilidad', mensaje: '' }))
      .mockResolvedValueOnce(turno({ accion: 'responder', mensaje: 'No hay horarios libres por ahora.' }))

    await responderConHerramientas(BASE, CONTEXTO)

    expect(accionesPermitidas(0)).toContain('consultar_disponibilidad')
    expect(accionesPermitidas(1)).toEqual(['responder', 'proponer_cita', 'calificar_lead'])
  })

  it('proponer_cita SIN inicio_iso no se ejecuta y obliga a responder (positivo: con inicio_iso sí se ejecuta)', async () => {
    vi.mocked(obtenerFranjasLibresVendedor).mockResolvedValue([{ inicio: '2026-12-01T21:00:00Z', fin: '2026-12-01T22:00:00Z' }])
    inferir
      .mockResolvedValueOnce(turno({ accion: 'consultar_disponibilidad', mensaje: '', dia: 'martes', hora: '16:00' }))
      .mockResolvedValueOnce(turno({ accion: 'proponer_cita', mensaje: '', inicio_iso: '' }))
      .mockResolvedValueOnce(turno({ accion: 'responder', mensaje: 'El martes 1 de diciembre a las 4:00 p. m. está libre. ¿La confirmas?' }))

    const r = await responderConHerramientas(BASE, CONTEXTO)

    expect(procesarSolicitudFranja).not.toHaveBeenCalled()
    expect(accionesPermitidas(2)).toEqual(['responder'])
    expect(inferir.mock.calls[2]![0].at(-1)!.contenido).toMatch(/pregúntale si la confirma/)
    expect(r.texto).toBe('El martes 1 de diciembre a las 4:00 p. m. está libre. ¿La confirmas?')

    vi.mocked(procesarSolicitudFranja).mockResolvedValue({ tipo: 'propuesta', inicioIso: '2026-12-01T21:00:00Z' })
    inferir
      .mockResolvedValueOnce(turno({ accion: 'proponer_cita', mensaje: '', inicio_iso: '2026-12-01T21:00:00Z' }))
      .mockResolvedValueOnce(turno({ accion: 'responder', mensaje: 'Listo, le envié la solicitud al propietario.' }))
    await responderConHerramientas(BASE, CONTEXTO)
    expect(procesarSolicitudFranja).toHaveBeenCalledWith('conv-1', '2026-12-01T21:00:00Z')
  })

  it('tras proponer la cita el turno acaba con el texto del código, con la etiqueta real y sin "confirmada"', async () => {
    vi.mocked(procesarSolicitudFranja).mockResolvedValue({ tipo: 'propuesta', inicioIso: '2026-12-01T21:00:00Z' })
    inferir
      .mockResolvedValueOnce(turno({ accion: 'proponer_cita', mensaje: '', inicio_iso: '2026-12-01T21:00:00Z' }))
      // El modelo decía "13:00" por un inicio UTC y "has confirmado": no se le pide otro texto.
      .mockResolvedValueOnce(turno({ accion: 'responder', mensaje: 'Has confirmado tu visita a las 21:00.' }))

    const r = await responderConHerramientas(BASE, CONTEXTO)

    expect(inferir).toHaveBeenCalledTimes(1)
    expect(r.texto).toBe(
      'Listo: tu solicitud de visita para el martes, 1 de diciembre, 4:00 p. m. ya le llegó al propietario. Todavía no está confirmada; te avisaremos aquí y en Mi cuenta cuando la acepte.',
    )

    // Con auto-confirmación del vendedor, el texto dice que quedó reservada.
    inferir.mockReset()
    vi.mocked(procesarSolicitudFranja).mockResolvedValue({ tipo: 'confirmada', citaId: 'c-1', inicioIso: '2026-12-01T21:00:00Z' })
    inferir.mockResolvedValueOnce(turno({ accion: 'proponer_cita', mensaje: '', inicio_iso: '2026-12-01T21:00:00Z' }))
    const confirmada = await responderConHerramientas(BASE, CONTEXTO)
    expect(confirmada.texto).toMatch(/^Listo: tu visita del martes, 1 de diciembre, 4:00 p\. m\. quedó reservada\./)
  })

  it('una acción fuera de las permitidas no se ejecuta y obliga a responder; nunca pasa del tope de rondas', async () => {
    vi.mocked(obtenerFranjasLibresVendedor).mockResolvedValue([])
    // El modelo insiste en consultar aunque el esquema ya no lo admita.
    inferir.mockImplementation(async (_m, _h, opciones) => {
      const acciones = (opciones?.esquemaRespuesta as { properties: { accion: { enum: string[] } } }).properties.accion.enum
      return acciones.length === 1
        ? turno({ accion: 'responder', mensaje: 'Por ahora el propietario no tiene horarios libres.' })
        : turno({ accion: 'consultar_disponibilidad', mensaje: '' })
    })

    const r = await responderConHerramientas(BASE, CONTEXTO)

    expect(r.texto).toBe('Por ahora el propietario no tiene horarios libres.')
    expect(obtenerFranjasLibresVendedor).toHaveBeenCalledTimes(1)
    expect(inferir.mock.calls.length).toBeLessThanOrEqual(MAXIMO_RONDAS_HERRAMIENTAS + 1)
  })

  it('si la respuesta no es JSON (p. ej. el Ollama falso de la CI), se toma como texto para el comprador', async () => {
    inferir.mockResolvedValueOnce(respuesta('Hola, soy el asistente virtual de esta propiedad.'))
    const r = await responderConHerramientas(BASE, CONTEXTO)
    expect(r.texto).toBe('Hola, soy el asistente virtual de esta propiedad.')
  })

  it('una acción desconocida no ejecuta nada y termina en respuesta segura (positivo: arriba, las conocidas sí)', async () => {
    inferir.mockResolvedValueOnce(turno({ accion: 'borrar_todo', mensaje: 'Hecho.' }))
    const r = await responderConHerramientas(BASE, CONTEXTO)
    expect(r.herramientas).toEqual([])
    expect(r.texto).toBeNull()
  })

  it('un "responder" que solo narra la llamada se queda sin texto (quien llama pone el respaldo)', async () => {
    inferir.mockResolvedValueOnce(turno({ accion: 'responder', mensaje: 'Invocando la función `consultar_disponibilidad`...' }))
    const r = await responderConHerramientas(BASE, CONTEXTO)
    expect(r.texto).toBeNull()
  })
})

describe('horaMencionada y diaMencionado (lo que pidió el comprador, sin depender del modelo)', () => {
  it.each([
    ['me gustaría el martes a las 4 de la tarde si es posible', '16:00'],
    ['Me sirve el martes a las 4 de la tarde?', '16:00'],
    ['a las 10 de la mañana', '10:00'],
    ['a las 7 de la noche', '19:00'],
    ['puede ser a las 4:30 pm', '16:30'],
    ['tipo 3 p. m.', '15:00'],
    ['a las 16:00', '16:00'],
    ['a las 9 am', '09:00'],
    ['a las 12', '12:00'],
    ['a las 4', '16:00'], // sin "de la mañana/tarde", una visita a las 1-6 es de la tarde
    ['a las 8', '08:00'],
  ])('%s → %s', (texto, hora) => {
    expect(horaMencionada(texto)).toBe(hora)
  })

  it.each([
    ['¿Qué horarios tienen disponibles?'],
    ['el 1 de diciembre'],
    ['tiene 3 habitaciones y 2 baños'],
    ['cuesta 350.000.000'],
  ])('sin hora: %s → null', (texto) => {
    expect(horaMencionada(texto)).toBeNull()
  })

  it('reconoce el día de la semana con o sin tilde (positivo y negativo)', () => {
    expect(diaMencionado('el miercoles en la tarde')).toBe('miércoles')
    expect(diaMencionado('Sábado a las 9')).toBe('sábado')
    expect(diaMencionado('me sirve el martes')).toBe('martes')
    expect(diaMencionado('¿qué horarios tienen?')).toBeNull()
  })
})

describe('periodo del día ("en la mañana")', () => {
  it.each([
    ['lunes en la mañana no hay disponible', 'mañana'],
    ['¿por la tarde el jueves?', 'tarde'],
    ['en la noche', 'noche'],
    ['el martes temprano en la manana', 'mañana'],
    ['¿qué horarios tienen?', null],
  ])('%s → %s', (texto, periodo) => {
    expect(periodoMencionado(texto)).toBe(periodo)
  })

  it('consultar con periodo filtra por la hora de Colombia y devuelve un resumen ya redactado', async () => {
    // Lunes 30 nov: 8, 9 a. m. (13:00Z, 14:00Z) y 2 p. m. (19:00Z).
    vi.mocked(obtenerFranjasLibresVendedor).mockResolvedValue([
      { inicio: '2026-11-30T13:00:00Z', fin: '2026-11-30T14:00:00Z' },
      { inicio: '2026-11-30T14:00:00Z', fin: '2026-11-30T15:00:00Z' },
      { inicio: '2026-11-30T19:00:00Z', fin: '2026-11-30T20:00:00Z' },
    ])
    const r = (await ejecutarHerramienta(llamada('consultar_disponibilidad', { dia: 'lunes', periodo: 'mañana' }), CONTEXTO)) as {
      franjas: { etiqueta: string }[]
      resumen: string
    }
    expect(r.franjas.map((f) => f.etiqueta)).toEqual(['lunes, 30 de noviembre, 8:00 a. m.', 'lunes, 30 de noviembre, 9:00 a. m.'])
    // qwen2.5:7b respondió "no hay en la mañana" con estas franjas delante: el resumen lo dice por él.
    expect(r.resumen).toMatch(/^SÍ hay 2 franjas libres el lunes en la mañana:/)

    const noche = (await ejecutarHerramienta(llamada('consultar_disponibilidad', { dia: 'lunes', periodo: 'noche' }), CONTEXTO)) as { resumen: string }
    expect(noche.resumen).toMatch(/^NO hay franjas libres el lunes en la noche/)
  })

  it('si el comprador dijo "por la tarde" sin hora, se ignora la hora que se inventa el modelo', async () => {
    // Salida real de qwen2.5:7b ante "¿y el jueves por la tarde?": hora "16:00".
    vi.mocked(obtenerFranjasLibresVendedor).mockResolvedValue([])
    inferir
      .mockResolvedValueOnce(turno({ accion: 'consultar_disponibilidad', mensaje: '', dia: 'jueves', hora: '16:00' }))
      .mockResolvedValueOnce(turno({ accion: 'responder', mensaje: 'No hay.' }))

    const r = await responderConHerramientas(
      [{ rol: 'system', contenido: 'prompt' }, { rol: 'user', contenido: '¿y el jueves por la tarde?' }],
      CONTEXTO,
    )

    expect(r.herramientas[0]!.argumentos).toEqual({ dia: 'jueves', periodo: 'tarde' })
  })

  it('si la respuesta promete la lista y la corta ("…con su etiqueta:"), el código la completa con las franjas reales', async () => {
    // Salida real de qwen2.5:7b: "Tenemos 8 franjas libres… Aquí te las presento con su etiqueta correspondiente:" y nada más.
    vi.mocked(obtenerFranjasLibresVendedor).mockResolvedValue([
      { inicio: '2026-11-26T17:00:00Z', fin: '2026-11-26T18:00:00Z' },
      { inicio: '2026-11-26T18:00:00Z', fin: '2026-11-26T19:00:00Z' },
    ])
    inferir
      .mockResolvedValueOnce(turno({ accion: 'consultar_disponibilidad', mensaje: '', dia: 'jueves', periodo: 'tarde' }))
      .mockResolvedValueOnce(turno({ accion: 'responder', mensaje: 'Tenemos 2 franjas libres el jueves en la tarde. Aquí te las presento:' }))

    const r = await responderConHerramientas(
      [{ rol: 'system', contenido: 'prompt' }, { rol: 'user', contenido: '¿y el jueves por la tarde?' }],
      CONTEXTO,
    )

    expect(r.texto).toBe(
      'Tenemos 2 franjas libres el jueves en la tarde. Aquí te las presento:\n- jueves, 26 de noviembre, 12:00 p. m.\n- jueves, 26 de noviembre, 1:00 p. m.',
    )
  })

  it('una respuesta que termina en ":" sin consulta previa no se toca (caso negativo)', async () => {
    inferir.mockResolvedValueOnce(turno({ accion: 'responder', mensaje: 'Esto es lo que necesito saber:' }))
    const r = await responderConHerramientas(BASE, CONTEXTO)
    expect(r.texto).toBe('Esto es lo que necesito saber:')
  })

  it('el periodo que escribió el comprador se completa aunque el modelo lo omita', async () => {
    vi.mocked(obtenerFranjasLibresVendedor).mockResolvedValue([{ inicio: '2026-11-30T13:00:00Z', fin: '2026-11-30T14:00:00Z' }])
    inferir
      .mockResolvedValueOnce(turno({ accion: 'consultar_disponibilidad', mensaje: '', dia: 'lunes' }))
      .mockResolvedValueOnce(turno({ accion: 'responder', mensaje: 'Sí, el lunes 30 a las 8:00 a. m.' }))

    const r = await responderConHerramientas(
      [{ rol: 'system', contenido: 'prompt' }, { rol: 'user', contenido: 'lunes en la mañana no hay disponible' }],
      CONTEXTO,
    )

    expect(r.herramientas[0]!.argumentos).toEqual({ dia: 'lunes', periodo: 'mañana' })
  })
})

describe('responderConHerramientas completa día y hora desde el mensaje del comprador', () => {
  it('si el modelo omite la hora que el comprador escribió, la consulta la incluye igual', async () => {
    vi.mocked(obtenerFranjasLibresVendedor).mockResolvedValue([{ inicio: '2026-12-01T21:00:00Z', fin: '2026-12-01T22:00:00Z' }])
    inferir
      .mockResolvedValueOnce(turno({ accion: 'consultar_disponibilidad', mensaje: '', dia: 'martes' }))
      .mockResolvedValueOnce(turno({ accion: 'responder', mensaje: 'El martes 1 de diciembre a las 4:00 p. m. está libre. ¿La confirmas?' }))

    const r = await responderConHerramientas(
      [{ rol: 'system', contenido: 'prompt' }, { rol: 'user', contenido: 'Me sirve el martes a las 4 de la tarde?' }],
      CONTEXTO,
    )

    expect(r.herramientas[0]!.argumentos).toEqual({ dia: 'martes', hora: '16:00' })
    expect(r.herramientas[0]!.resultado).toMatchObject({ franja_pedida: { inicio_iso: '2026-12-01T21:00:00Z' } })
  })

  it('si el último mensaje solo confirma ("sí, confírmala"), toma día y hora del pedido anterior del comprador', async () => {
    vi.mocked(obtenerFranjasLibresVendedor).mockResolvedValue([{ inicio: '2026-12-01T21:00:00Z', fin: '2026-12-01T22:00:00Z' }])
    vi.mocked(procesarSolicitudFranja).mockResolvedValue({ tipo: 'propuesta', inicioIso: '2026-12-01T21:00:00Z' })
    inferir
      .mockResolvedValueOnce(turno({ accion: 'consultar_disponibilidad', mensaje: '' }))
      .mockResolvedValueOnce(turno({ accion: 'proponer_cita', mensaje: '', inicio_iso: '2026-12-01T21:00:00Z' }))
      .mockResolvedValueOnce(turno({ accion: 'responder', mensaje: 'Listo, le envié la solicitud al propietario.' }))

    const r = await responderConHerramientas(
      [
        { rol: 'system', contenido: 'prompt' },
        { rol: 'user', contenido: 'Me sirve el martes a las 4 de la tarde?' },
        { rol: 'assistant', contenido: 'El martes 1 de diciembre a las 4:00 p. m. está libre. ¿La confirmas?' },
        { rol: 'user', contenido: 'Sí, confírmala por favor' },
      ],
      CONTEXTO,
    )

    expect(r.herramientas[0]!.argumentos).toEqual({ dia: 'martes', hora: '16:00' })
    expect(procesarSolicitudFranja).toHaveBeenCalledWith('conv-1', '2026-12-01T21:00:00Z')
  })

  it('al confirmar, proponer_cita usa la franja REAL que pidió el comprador, no la fecha que escribe el modelo', async () => {
    // Salida real de qwen2.5:7b tras "Sí, confírmala": inicio_iso "2022-11-29T16:00:00" (inventado).
    vi.mocked(obtenerFranjasLibresVendedor).mockResolvedValue([{ inicio: '2026-12-01T21:00:00Z', fin: '2026-12-01T22:00:00Z' }])
    vi.mocked(procesarSolicitudFranja).mockResolvedValue({ tipo: 'propuesta', inicioIso: '2026-12-01T21:00:00Z' })
    inferir
      .mockResolvedValueOnce(turno({ accion: 'proponer_cita', mensaje: '', inicio_iso: '2022-11-29T16:00:00' }))
      .mockResolvedValueOnce(turno({ accion: 'responder', mensaje: 'Listo, le envié la solicitud al propietario.' }))

    const r = await responderConHerramientas(
      [
        { rol: 'system', contenido: 'prompt' },
        { rol: 'user', contenido: 'me gustaria el martes a las 4 de la tarde si es posible' },
        { rol: 'assistant', contenido: 'El martes 1 de diciembre a las 4:00 p. m. está libre. ¿La confirmas?' },
        { rol: 'user', contenido: 'Sí, confírmala por favor' },
      ],
      CONTEXTO,
    )

    expect(procesarSolicitudFranja).toHaveBeenCalledWith('conv-1', '2026-12-01T21:00:00Z')
    expect(r.herramientas[0]!.argumentos).toEqual({ inicio_iso: '2026-12-01T21:00:00Z' })
  })

  it('sin día ni hora en los mensajes del comprador, proponer_cita conserva el inicio que eligió el modelo', async () => {
    vi.mocked(procesarSolicitudFranja).mockResolvedValue({ tipo: 'propuesta', inicioIso: '2026-11-26T14:00:00Z' })
    inferir
      .mockResolvedValueOnce(turno({ accion: 'proponer_cita', mensaje: '', inicio_iso: '2026-11-26T14:00:00Z' }))
      .mockResolvedValueOnce(turno({ accion: 'responder', mensaje: 'Listo.' }))

    await responderConHerramientas(
      [{ rol: 'system', contenido: 'prompt' }, { rol: 'user', contenido: 'la primera opción que me diste' }],
      CONTEXTO,
    )

    expect(obtenerFranjasLibresVendedor).not.toHaveBeenCalled()
    expect(procesarSolicitudFranja).toHaveBeenCalledWith('conv-1', '2026-11-26T14:00:00Z')
  })

  it('si el último mensaje cambia de día sin hora ("mejor el jueves"), no reutiliza la hora vieja de otro día', async () => {
    vi.mocked(obtenerFranjasLibresVendedor).mockResolvedValue([])
    inferir
      .mockResolvedValueOnce(turno({ accion: 'consultar_disponibilidad', mensaje: '' }))
      .mockResolvedValueOnce(turno({ accion: 'responder', mensaje: 'Para el jueves no hay horarios.' }))

    const r = await responderConHerramientas(
      [
        { rol: 'system', contenido: 'prompt' },
        { rol: 'user', contenido: '¿el martes a las 4 de la tarde?' },
        { rol: 'assistant', contenido: 'Ese no está libre.' },
        { rol: 'user', contenido: 'ok, entonces mejor el jueves' },
      ],
      CONTEXTO,
    )

    expect(r.herramientas[0]!.argumentos).toEqual({ dia: 'jueves' })
  })

  it('una franja rechazada devuelve las franjas REALES libres, para que el modelo no las invente', async () => {
    vi.mocked(procesarSolicitudFranja).mockRejectedValue(new ErrorIA('IA002', 'Franja solicitada no disponible o caducada'))
    vi.mocked(obtenerFranjasLibresVendedor).mockResolvedValue([{ inicio: '2026-11-26T14:00:00Z', fin: '2026-11-26T15:00:00Z' }])
    const r = (await ejecutarHerramienta(llamada('proponer_cita', { inicio_iso: '2026-11-24T21:00:00Z' }), CONTEXTO)) as {
      error: string
      franjas: { etiqueta: string }[]
    }
    expect(r.error).toMatch(/no está disponible/)
    expect(r.franjas[0]!.etiqueta).toMatch(/^jueves, 26 de noviembre, 9:00/)
  })

  it('la instrucción de una franja libre trae su etiqueta exacta, para que el modelo no cambie la fecha', async () => {
    vi.mocked(obtenerFranjasLibresVendedor).mockResolvedValue([{ inicio: '2026-12-01T21:00:00Z', fin: '2026-12-01T22:00:00Z' }])
    const r = (await ejecutarHerramienta(llamada('consultar_disponibilidad', { dia: 'martes', hora: '16:00' }), CONTEXTO)) as { instruccion: string }
    expect(r.instruccion).toMatch(/"martes, 1 de diciembre, 4:00/)
  })

  it('lo que el modelo sí indicó se respeta (no se pisa con lo del mensaje)', async () => {
    vi.mocked(obtenerFranjasLibresVendedor).mockResolvedValue([])
    inferir
      .mockResolvedValueOnce(turno({ accion: 'consultar_disponibilidad', mensaje: '', dia: 'jueves', hora: '10:00' }))
      .mockResolvedValueOnce(turno({ accion: 'responder', mensaje: 'No hay.' }))

    const r = await responderConHerramientas(
      [{ rol: 'system', contenido: 'prompt' }, { rol: 'user', contenido: 'mejor el jueves a las 10 de la mañana, no el martes a las 4' }],
      CONTEXTO,
    )

    expect(r.herramientas[0]!.argumentos).toEqual({ dia: 'jueves', hora: '10:00' })
  })
})

// Casos reales de la conversación del 25 al 29 de noviembre (qwen2.5:7b local).
describe('agendamiento: la franja reservada es la que pidió o se le ofreció al comprador', () => {
  // Lunes 30 de noviembre en Bogotá (UTC-5): 8:00 a. m. libre, 1:00 p. m. ocupada.
  const LUNES_8 = '2026-11-30T13:00:00+00:00'
  const LIBRES = [
    { inicio: LUNES_8, fin: '2026-11-30T14:00:00+00:00' },
    { inicio: '2026-11-30T19:00:00+00:00', fin: '2026-11-30T20:00:00+00:00' }, // 2:00 p. m.
  ]
  const accionesDe = (n: number) =>
    (inferir.mock.calls[n]![2]?.esquemaRespuesta as { properties: { accion: { enum: string[] } } }).properties.accion.enum

  it('"lunes a la 1" ocupada: proponer_cita NO usa el ISO del modelo (13:00 UTC = 8:00 a. m.); positivo: la 2 libre sí se propone', async () => {
    vi.mocked(obtenerFranjasLibresVendedor).mockResolvedValue(LIBRES)
    inferir
      .mockResolvedValueOnce(turno({ accion: 'proponer_cita', mensaje: '', inicio_iso: LUNES_8 }))
      .mockResolvedValueOnce(turno({ accion: 'responder', mensaje: 'La 1:00 p. m. no está libre; ¿te sirve a las 2:00 p. m.?' }))

    const r = await responderConHerramientas(
      [{ rol: 'system', contenido: 'prompt' }, { rol: 'user', contenido: 'lunes a la 1' }],
      CONTEXTO,
    )

    expect(procesarSolicitudFranja).not.toHaveBeenCalled()
    const resultado = inferir.mock.calls[1]![0].at(-1)!.contenido
    expect(resultado).toMatch(/1:00 p\. m\.\) NO está libre y NO reservaste nada/)
    expect(resultado).toMatch(/lunes, 30 de noviembre, 2:00 p\. m\./)
    expect(r.texto).toBe('La 1:00 p. m. no está libre; ¿te sirve a las 2:00 p. m.?')

    vi.mocked(procesarSolicitudFranja).mockResolvedValue({ tipo: 'propuesta', inicioIso: '2026-11-30T19:00:00+00:00' })
    inferir.mockResolvedValueOnce(turno({ accion: 'proponer_cita', mensaje: '', inicio_iso: LUNES_8 }))
    await responderConHerramientas([{ rol: 'system', contenido: 'prompt' }, { rol: 'user', contenido: 'lunes a las 2' }], CONTEXTO)
    expect(procesarSolicitudFranja).toHaveBeenCalledWith('conv-1', '2026-11-30T19:00:00+00:00')
  })

  it('si la consulta dice que la hora pedida NO está libre, ya no se puede proponer (positivo: si está libre, sí)', async () => {
    vi.mocked(obtenerFranjasLibresVendedor).mockResolvedValue(LIBRES)
    inferir
      .mockResolvedValueOnce(turno({ accion: 'consultar_disponibilidad', mensaje: '', dia: 'lunes', hora: '13:00' }))
      .mockResolvedValueOnce(turno({ accion: 'responder', mensaje: 'A la 1 no hay.' }))
    await responderConHerramientas([{ rol: 'system', contenido: 'prompt' }, { rol: 'user', contenido: 'lunes a la 1' }], CONTEXTO)
    expect(accionesDe(1)).toEqual(['responder', 'calificar_lead'])

    inferir.mockReset()
    inferir
      .mockResolvedValueOnce(turno({ accion: 'consultar_disponibilidad', mensaje: '', dia: 'lunes', hora: '08:00' }))
      .mockResolvedValueOnce(turno({ accion: 'responder', mensaje: 'A las 8 sí.' }))
    await responderConHerramientas([{ rol: 'system', contenido: 'prompt' }, { rol: 'user', contenido: 'lunes a las 8 de la mañana' }], CONTEXTO)
    expect(accionesDe(1)).toEqual(['responder', 'proponer_cita', 'calificar_lead'])
  })

  it('"no, eso es todo" tras proponer la visita no vuelve a proponer (positivo: nombrar otra franja sí puede)', async () => {
    vi.mocked(obtenerFranjasLibresVendedor).mockResolvedValue(LIBRES)
    const propuestaPrevia = [
      { nombre: 'proponer_cita', resultado: { resultado: 'propuesta', etiqueta: 'lunes, 30 de noviembre, 8:00 a. m.' } },
    ]
    const historial = (ultimo: string): MensajeHistorial[] => [
      { rol: 'system', contenido: 'prompt' },
      { rol: 'user', contenido: 'lunes a la 1' },
      { rol: 'assistant', contenido: 'Listo, le envié al propietario tu solicitud.', herramientasPrevias: propuestaPrevia },
      { rol: 'user', contenido: ultimo },
    ]
    // Salida real del modelo: re-proponía "2022-11-30T13:00:00" o decía "ha sido confirmada".
    inferir.mockResolvedValue(turno({ accion: 'proponer_cita', mensaje: '', inicio_iso: '2022-11-30T13:00:00' }))

    const r = await responderConHerramientas(historial('no, eso es todo.'), CONTEXTO)

    // Despedida: la escribe el código con el estado real, sin llamar al modelo.
    expect(inferir).not.toHaveBeenCalled()
    expect(procesarSolicitudFranja).not.toHaveBeenCalled()
    expect(r.texto).toMatch(/lunes, 30 de noviembre, 8:00 a\. m\. sigue pendiente de que el propietario la acepte/)

    // Si además pregunta algo, sí responde el modelo, pero sin poder volver a proponer.
    inferir.mockReset()
    inferir
      .mockResolvedValueOnce(turno({ accion: 'proponer_cita', mensaje: '', inicio_iso: '2022-11-30T13:00:00' }))
      .mockResolvedValueOnce(turno({ accion: 'responder', mensaje: 'Sí, tiene parqueadero.' }))
    const pregunta = await responderConHerramientas(historial('no, eso es todo. ¿Tiene parqueadero?'), CONTEXTO)
    expect(accionesDe(0)).not.toContain('proponer_cita')
    expect(procesarSolicitudFranja).not.toHaveBeenCalled()
    expect(pregunta.texto).toBe('Sí, tiene parqueadero.')
    // El modelo sabe que la visita está pendiente del propietario ("te veré el lunes" la daba por hecha).
    const nota = inferir.mock.calls[0]![0].find((m) => m.rol === 'system' && m.contenido.includes('PENDIENTE'))
    expect(nota?.contenido).toMatch(/lunes, 30 de noviembre, 8:00 a\. m\..*PENDIENTE/)

    inferir.mockReset()
    inferir.mockResolvedValueOnce(turno({ accion: 'responder', mensaje: 'Reviso las 2.' }))
    await responderConHerramientas(historial('mejor el lunes a las 2'), CONTEXTO)
    expect(accionesDe(0)).toContain('proponer_cita')
  })

  it('"si perfecto" reserva la franja que el asistente ofreció en su turno anterior (negativo: sin oferta, no se inventa)', async () => {
    vi.mocked(procesarSolicitudFranja).mockResolvedValue({ tipo: 'propuesta', inicioIso: LUNES_8 })
    const oferta = [
      { nombre: 'consultar_disponibilidad', resultado: { franja_pedida: { inicio_iso: LUNES_8, etiqueta: 'lunes, 30 de noviembre, 8:00 a. m.' } } },
    ]
    inferir.mockResolvedValueOnce(turno({ accion: 'proponer_cita', mensaje: '', inicio_iso: '2022-11-30T08:00:00' }))

    const r = await responderConHerramientas(
      [
        { rol: 'system', contenido: 'prompt' },
        { rol: 'user', contenido: 'listo lunes a primera hora' },
        { rol: 'assistant', contenido: 'Podemos programarla el lunes a las 8:00 a. m. ¿Te parece bien?', herramientasPrevias: oferta },
        { rol: 'user', contenido: 'si perfecto' },
      ],
      CONTEXTO,
    )

    expect(procesarSolicitudFranja).toHaveBeenCalledWith('conv-1', LUNES_8)
    expect(r.texto).toMatch(/para el lunes, 30 de noviembre, 8:00 a\. m\./)

    // Si la consulta anterior NO encontró la hora (franja_pedida null), no hay oferta que reservar.
    vi.mocked(procesarSolicitudFranja).mockReset()
    vi.mocked(procesarSolicitudFranja).mockRejectedValue(new ErrorIA('IA002', 'Franja solicitada no disponible o caducada'))
    vi.mocked(obtenerFranjasLibresVendedor).mockResolvedValue(LIBRES)
    inferir
      .mockResolvedValueOnce(turno({ accion: 'proponer_cita', mensaje: '', inicio_iso: '2022-11-30T08:00:00' }))
      .mockResolvedValueOnce(turno({ accion: 'responder', mensaje: '¿Cuál de las franjas te sirve?' }))
    await responderConHerramientas(
      [
        { rol: 'system', contenido: 'prompt' },
        { rol: 'assistant', contenido: 'No hay a esa hora.', herramientasPrevias: [{ nombre: 'consultar_disponibilidad', resultado: { franja_pedida: null } }] },
        { rol: 'user', contenido: 'si perfecto' },
      ],
      CONTEXTO,
    )
    expect(procesarSolicitudFranja).toHaveBeenCalledWith('conv-1', '2022-11-30T08:00:00')
  })
})

describe('herramientasDeFila y turnoAnterior', () => {
  it('lee la columna tool_calls guardada como texto JSON y descarta lo que no tiene forma (positivo y negativo)', () => {
    const fila = JSON.stringify([{ nombre: 'proponer_cita', argumentos: {}, resultado: { resultado: 'propuesta' } }, { x: 1 }])
    expect(herramientasDeFila(fila)).toEqual([{ nombre: 'proponer_cita', resultado: { resultado: 'propuesta' } }])
    expect(herramientasDeFila('no es json')).toBeUndefined()
    expect(herramientasDeFila(null)).toBeUndefined()
  })

  it('una propuesta fallida (error) no cuenta como "ya propuso"', () => {
    const conError: MensajeHistorial[] = [
      { rol: 'assistant', contenido: 'x', herramientasPrevias: [{ nombre: 'proponer_cita', resultado: { error: 'no disponible' } }] },
    ]
    expect(turnoAnterior(conError)).toEqual({ yaPropuso: false, ofrecida: null })
    const hecha: MensajeHistorial[] = [
      { rol: 'assistant', contenido: 'x', herramientasPrevias: [{ nombre: 'proponer_cita', resultado: { resultado: 'confirmada' } }] },
    ]
    expect(turnoAnterior(hecha).yaPropuso).toBe(true)
  })
})

describe('limpiarNarracionHerramientas', () => {
  it('quita las líneas que narran la llamada y deja el resto (positivo: el texto normal no se toca)', () => {
    const texto = 'Perfecto, vamos a verificar el martes a las 4.\n\nInvocando la función `consultar_disponibilidad` para verificar...'
    expect(limpiarNarracionHerramientas(texto)).toBe('Perfecto, vamos a verificar el martes a las 4.')
    expect(limpiarNarracionHerramientas('El martes a las 4 está libre.')).toBe('El martes a las 4 está libre.')
    expect(limpiarNarracionHerramientas('Voy a usar proponer_cita ahora')).toBe('')
    expect(limpiarNarracionHerramientas('Claro.\n</tool_call>')).toBe('Claro.')
  })

  it('convierte las listas HTML en líneas con guion y quita el resto de etiquetas (el chat muestra texto plano)', () => {
    expect(limpiarNarracionHerramientas('Opciones:<ul><li>Martes, 4:00 p. m.</li><li>Miércoles, 8:00 a. m.</li></ul>¿Te sirve <b>alguna</b>?'))
      .toBe('Opciones:\n- Martes, 4:00 p. m.\n- Miércoles, 8:00 a. m.\n¿Te sirve alguna?')
    // Viñetas vacías (el modelo deja <li></li>): fuera.
    expect(limpiarNarracionHerramientas('Opciones:<ul><li>Martes</li><li></li><li> </li></ul>')).toBe('Opciones:\n- Martes')
  })
})

describe('ejecutarHerramienta', () => {
  it('consultar_disponibilidad usa el vendedor del CONTEXTO del servidor, nunca uno que mande el modelo', async () => {
    vi.mocked(obtenerFranjasLibresVendedor).mockResolvedValue([])
    await ejecutarHerramienta(llamada('consultar_disponibilidad', { dias: 7, vendedor_id: 'otro' }), CONTEXTO)
    expect(obtenerFranjasLibresVendedor).toHaveBeenCalledWith('vendedor-1', 7)
  })

  it('sin franjas lo dice en el resultado, para que el modelo no las invente', async () => {
    vi.mocked(obtenerFranjasLibresVendedor).mockResolvedValue([])
    const r = await ejecutarHerramienta(llamada('consultar_disponibilidad', {}), CONTEXTO)
    expect(r).toMatchObject({ franjas: [] })
    expect(JSON.stringify(r)).toMatch(/no tiene horarios disponibles/)
  })

  it('consultar_disponibilidad devuelve como mucho 8 franjas con su etiqueta en hora de Colombia', async () => {
    vi.mocked(obtenerFranjasLibresVendedor).mockResolvedValue(
      Array.from({ length: 20 }, (_, i) => ({ inicio: `2026-11-${10 + i}T14:00:00Z`, fin: `2026-11-${10 + i}T15:00:00Z` })),
    )
    const r = (await ejecutarHerramienta(llamada('consultar_disponibilidad', {}), CONTEXTO)) as { franjas: { etiqueta: string }[]; total: number }
    expect(r.franjas).toHaveLength(8)
    expect(r.total).toBe(20)
    expect(r.franjas[0]!.etiqueta).toMatch(/9:00/)
  })

  it('sin día pedido reparte las franjas: como mucho 2 por día, para cubrir varios días', async () => {
    // 3 franjas por día (8, 9 y 10 a. m. de Bogotá) durante 5 días.
    vi.mocked(obtenerFranjasLibresVendedor).mockResolvedValue(
      [24, 25, 26, 27, 28].flatMap((d) => [13, 14, 15].map((h) => ({ inicio: `2026-11-${d}T${h}:00:00Z`, fin: `2026-11-${d}T${h + 1}:00:00Z` }))),
    )
    const r = (await ejecutarHerramienta(llamada('consultar_disponibilidad', {}), CONTEXTO)) as { franjas: { inicio_iso: string }[] }
    const dias = r.franjas.map((f) => f.inicio_iso.slice(0, 10))
    expect(new Set(dias).size).toBe(4)
    expect(Math.max(...[...new Set(dias)].map((d) => dias.filter((x) => x === d).length))).toBe(2)
  })

  it('con un día pedido ("martes") devuelve solo franjas de ese día de la semana, en hora de Colombia', async () => {
    // 24 nov 2026 es martes; 25 miércoles; 1 dic martes. 21:00Z = 4:00 p. m. en Bogotá.
    vi.mocked(obtenerFranjasLibresVendedor).mockResolvedValue([
      { inicio: '2026-11-25T21:00:00Z', fin: '2026-11-25T22:00:00Z' },
      { inicio: '2026-12-01T21:00:00Z', fin: '2026-12-01T22:00:00Z' },
      { inicio: '2026-12-02T21:00:00Z', fin: '2026-12-02T22:00:00Z' },
    ])
    const r = (await ejecutarHerramienta(llamada('consultar_disponibilidad', { dia: 'martes' }), CONTEXTO)) as { franjas: { etiqueta: string }[] }
    expect(r.franjas).toHaveLength(1)
    expect(r.franjas[0]!.etiqueta).toMatch(/^martes, 1 de diciembre, 4:00/)

    // Un día sin franjas lo dice, en vez de devolver otros días como si fueran ese.
    const domingo = await ejecutarHerramienta(llamada('consultar_disponibilidad', { dia: 'domingo' }), CONTEXTO)
    expect(domingo).toMatchObject({ franjas: [] })
    expect(JSON.stringify(domingo)).toMatch(/domingo/)
  })

  it('con día y hora ("martes", "16:00") dice de forma determinista si ESA franja está libre', async () => {
    // qwen2.5:7b leía mal la lista y respondía "no hay disponibilidad el martes
    // a las 4" teniendo la franja delante: la coincidencia la decide el código.
    vi.mocked(obtenerFranjasLibresVendedor).mockResolvedValue([
      { inicio: '2026-12-01T20:00:00Z', fin: '2026-12-01T21:00:00Z' }, // martes 3:00 p. m.
      { inicio: '2026-12-01T21:00:00Z', fin: '2026-12-01T22:00:00Z' }, // martes 4:00 p. m.
    ])
    const libre = (await ejecutarHerramienta(llamada('consultar_disponibilidad', { dia: 'martes', hora: '16:00' }), CONTEXTO)) as {
      franja_pedida: { inicio_iso: string; etiqueta: string } | null
    }
    expect(libre.franja_pedida?.inicio_iso).toBe('2026-12-01T21:00:00Z')
    expect(libre.franja_pedida?.etiqueta).toMatch(/^martes, 1 de diciembre, 4:00/)

    const ocupada = (await ejecutarHerramienta(llamada('consultar_disponibilidad', { dia: 'martes', hora: '18:00' }), CONTEXTO)) as {
      franja_pedida: unknown
      franjas: unknown[]
    }
    expect(ocupada.franja_pedida).toBeNull()
    expect(ocupada.franjas).toHaveLength(2)
    expect(JSON.stringify(ocupada)).toMatch(/NO está libre/)
  })

  it('una hora con formato inválido se ignora (no rompe la consulta)', async () => {
    vi.mocked(obtenerFranjasLibresVendedor).mockResolvedValue([{ inicio: '2026-12-01T21:00:00Z', fin: '2026-12-01T22:00:00Z' }])
    const r = (await ejecutarHerramienta(llamada('consultar_disponibilidad', { hora: '4 de la tarde' }), CONTEXTO)) as { franjas: unknown[] }
    expect(r).not.toHaveProperty('franja_pedida')
    expect(r.franjas).toHaveLength(1)
  })

  it('proponer_cita pasa la conversación del contexto y el inicio pedido', async () => {
    vi.mocked(procesarSolicitudFranja).mockResolvedValue({ tipo: 'propuesta', inicioIso: '2026-11-24T21:00:00Z' })
    const r = await ejecutarHerramienta(llamada('proponer_cita', { inicio_iso: '2026-11-24T21:00:00Z' }), CONTEXTO)
    expect(procesarSolicitudFranja).toHaveBeenCalledWith('conv-1', '2026-11-24T21:00:00Z')
    expect(r).toMatchObject({ resultado: 'propuesta' })
  })

  it('una franja no disponible vuelve como error explicado, sin lanzar', async () => {
    vi.mocked(procesarSolicitudFranja).mockRejectedValue(new ErrorIA('IA002', 'Franja solicitada no disponible o caducada'))
    const r = await ejecutarHerramienta(llamada('proponer_cita', { inicio_iso: '2026-11-24T21:00:00Z' }), CONTEXTO)
    expect(JSON.stringify(r)).toMatch(/no está disponible/)
  })

  it('argumentos inválidos o herramienta desconocida: error, sin ejecutar nada (positivo: calificar_lead válido sí)', async () => {
    expect(await ejecutarHerramienta(llamada('proponer_cita', {}), CONTEXTO)).toMatchObject({ error: expect.any(String) })
    expect(await ejecutarHerramienta({ ...llamada('proponer_cita', {}), function: { name: 'proponer_cita', arguments: '{no es json' } }, CONTEXTO)).toMatchObject({ error: expect.any(String) })
    expect(await ejecutarHerramienta(llamada('borrar_todo', {}), CONTEXTO)).toMatchObject({ error: expect.any(String) })
    expect(procesarSolicitudFranja).not.toHaveBeenCalled()

    vi.mocked(calificarLeadConversacion).mockResolvedValue({ ok: true, decision: 'aceptado', razon: 'Interés real' })
    expect(await ejecutarHerramienta(llamada('calificar_lead', { decision: 'aceptado', razon: 'Interés real' }), CONTEXTO)).toMatchObject({ ok: true })
    expect(calificarLeadConversacion).toHaveBeenCalledWith('conv-1', 'aceptado', 'Interés real')
  })
})
