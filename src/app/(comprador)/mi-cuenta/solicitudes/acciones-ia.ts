'use server'

import { revalidatePath } from 'next/cache'
import { z } from 'zod'
import { rolDesdeToken } from '@/lib/auth/roles'
import { crearClienteServidor } from '@/lib/supabase/cliente-servidor'
import { MENSAJE_PROPIEDAD_NO_DISPONIBLE } from '@/lib/ia/consultas'

export interface ResultadoMensajeComprador {
  ok: boolean
  error?: string
  codigo?: string
  status?: number
  respuesta?: string
}

/**
 * Mismo tope que el maxLength de la caja de texto del chat. El del navegador
 * no protege nada: quien llame al server action directamente puede mandar
 * cerca de 1 MB, y cada turno reenvia el historial completo al modelo. Sin
 * este tope, un solo comprador podia hacer que el portal pagara cientos de
 * miles de tokens por mensaje.
 */
const LARGO_MAXIMO_MENSAJE = 500

/**
 * Si el modelo no deja texto útil (solo pidió herramientas o narró la
 * llamada). Antes era "Mensaje procesado con éxito.", que no le dice nada al
 * comprador.
 */
const RESPALDO_SIN_TEXTO =
  'Recibí tu mensaje, pero no pude completar la respuesta. ¿Puedes repetirme qué necesitas o qué horario te sirve?'

export async function enviarMensajeComprador(
  conversacionId: string,
  contenido: string,
): Promise<ResultadoMensajeComprador> {
  if (typeof contenido !== 'string') {
    return { ok: false, error: 'El mensaje no puede estar vacío' }
  }
  const textoLimpio = contenido.trim()
  if (!textoLimpio) {
    return { ok: false, error: 'El mensaje no puede estar vacío' }
  }
  if (textoLimpio.length > LARGO_MAXIMO_MENSAJE) {
    return {
      ok: false,
      error: `El mensaje no puede pasar de ${LARGO_MAXIMO_MENSAJE} caracteres.`,
    }
  }

  const supabase = await crearClienteServidor()
  const { data } = await supabase.auth.getUser()
  const usuario = data?.user
  if (!usuario) {
    return { ok: false, error: 'No autenticado' }
  }

  // 1. Validar conversacion y pertenencia
  const { data: conv, error: errConv } = await supabase
    .from('conversaciones_ia')
    .select('id, lead_id, comprador_id, vendedor_id, propiedad_id, estado_conversacion')
    .eq('id', conversacionId)
    .eq('comprador_id', usuario.id)
    .maybeSingle()

  if (errConv || !conv) {
    return { ok: false, error: 'Conversación no encontrada' }
  }

  // 1b. Solo se conversa sobre una propiedad publicada. Vendida, pausada o
  // retirada, el asistente ya no atiende: seguía ofreciendo visitas a una
  // casa vendida. Con la sesión del comprador RLS solo deja leer las
  // publicadas, así que "no la veo" ya es "no está disponible". Va antes de
  // registrar el mensaje: no se guarda ni cuenta para los límites.
  const { data: propiedad, error: errPropiedad } = await supabase
    .from('propiedades')
    .select('id')
    .eq('id', conv.propiedad_id)
    .eq('estado', 'publicada')
    .maybeSingle()
  if (errPropiedad) {
    console.error('[IA] Error al comprobar el estado de la propiedad del chat:', errPropiedad.code)
    return { ok: false, error: 'No pudimos enviar tu mensaje. Inténtalo de nuevo en un momento.' }
  }
  if (!propiedad) {
    return { ok: false, error: MENSAJE_PROPIEDAD_NO_DISPONIBLE, codigo: 'PROPIEDAD_NO_DISPONIBLE' }
  }

  // 2. Comprobar limites de abuso (§10) e insertar el mensaje del comprador.
  // Es UNA sola llamada atomica (CN-013): comprobar y luego insertar por
  // separado dejaba pasar una rafaga de envios simultaneos entera.
  try {
    const { registrarMensajeComprador } = await import('@/lib/ia/limites')
    await registrarMensajeComprador(conversacionId, usuario.id, textoLimpio)
  } catch (err: unknown) {
    const errObj = err as { status?: number; codigo?: string; message?: string }
    // Antes que el 429 generico: "espera un momento" no es verdad aqui, la
    // conversacion queda en pausa hasta que se cierre otra o pasen 24 h.
    if (errObj.codigo === 'IA_CONCURRENCIA') {
      const { MENSAJE_CONCURRENCIA } = await import('@/lib/ia/limites')
      return { ok: false, error: MENSAJE_CONCURRENCIA, codigo: 'IA_CONCURRENCIA', status: 429 }
    }
    if (errObj.status === 429) {
      return {
        ok: false,
        error: 'Por favor espera un momento antes de enviar otro mensaje.',
        codigo: '429',
        status: 429,
      }
    }
    if (errObj.codigo === 'IA_TOPE_TURNOS' || errObj.message?.includes('10 turnos')) {
      return {
        ok: false,
        error: 'Has alcanzado el límite de turnos para esta conversación.',
        codigo: 'IA_TOPE_TURNOS',
      }
    }
    if (errObj.codigo === 'IA_TOPE_TOKENS') {
      return {
        ok: false,
        error: 'Esta conversación llegó a su límite. El propietario ya tiene tu solicitud y puede contactarte directamente.',
        codigo: 'IA_TOPE_TOKENS',
      }
    }
    // Solo los errores de limite traen un mensaje pensado para el comprador.
    // Cualquier otro (por ejemplo, un fallo de la base al contar mensajes)
    // lleva detalles internos que no deben llegar al navegador. El código
    // interno ("[IA_...]") tampoco: es para los registros, no para el comprador.
    if (errObj.codigo?.startsWith('IA_')) {
      return { ok: false, error: errObj.message?.replace(/^\[[A-Z0-9_]+\]\s*/, '') ?? 'Límite excedido' }
    }
    console.error('[IA] Error al verificar limites de la conversacion:', err)
    return { ok: false, error: 'No pudimos enviar tu mensaje. Inténtalo de nuevo en un momento.' }
  }

  const { crearClienteAdmin } = await import('@/lib/supabase/cliente-admin')
  const admin = crearClienteAdmin()

  // 4. Inferencia con el modelo local (Ollama), con RAG sobre el ultimo mensaje
  let respuestaTexto = 'He recibido tu mensaje. Estamos procesando tu solicitud.'
  try {
    const { construirSystemPrompt, lugarDeBarrio } = await import('@/lib/ia/prompts')

    // Obtener propiedad
    const { data: prop } = await admin
      .from('propiedades')
      .select('titulo, tipo_inmueble, operacion, precio, moneda, habitaciones, banos, area_m2, descripcion, barrio:barrios(nombre, ciudad)')
      .eq('id', conv.propiedad_id)
      .single()

    const ficha = {
      titulo: prop?.titulo ?? 'Inmueble',
      tipo_inmueble: prop?.tipo_inmueble ?? 'apartamento',
      operacion: prop?.operacion ?? 'venta',
      precio: prop?.precio ?? 0,
      moneda: prop?.moneda ?? 'COP',
      habitaciones: prop?.habitaciones,
      banos: prop?.banos,
      area_m2: prop?.area_m2,
      descripcion: prop?.descripcion,
      barrio: lugarDeBarrio(prop?.barrio as unknown as { nombre: string; ciudad?: string | null } | null),
    }

    // RAG: politicas del portal y propiedades parecidas a lo que pregunta. Con
    // la sesion del comprador (RLS): solo lee fichas publicadas, como el catalogo.
    const { recuperarContexto } = await import('@/lib/rag/contexto')
    const contexto = await recuperarContexto(supabase, {
      consulta: textoLimpio,
      propiedadId: conv.propiedad_id,
      operacion: ficha.operacion,
    })
    const systemPrompt = construirSystemPrompt(ficha, new Date(), contexto)

    // Obtener historial
    const { data: historial } = await admin
      .from('mensajes_ia')
      .select('emisor, contenido, creado_en, tool_calls')
      .eq('conversacion_id', conversacionId)
      .order('creado_en', { ascending: true })

    // Con herramientas EJECUTADAS (disponibilidad, proponer cita, calificar).
    // El vendedor y la conversación salen de la fila verificada arriba, nunca
    // de los argumentos del modelo.
    const { responderConHerramientas, herramientasDeFila } = await import('@/lib/ia/conversar')

    // Las herramientas de cada turno del asistente van aparte (no al modelo):
    // dicen qué franja ofreció y si ya propuso la visita.
    const mensajesInferencia = [
      { rol: 'system' as const, contenido: systemPrompt },
      ...(historial ?? []).map((h) =>
        h.emisor === 'agente_ia'
          ? { rol: 'assistant' as const, contenido: h.contenido, herramientasPrevias: herramientasDeFila(h.tool_calls) }
          : { rol: 'user' as const, contenido: h.contenido },
      ),
    ]

    const turno = await responderConHerramientas(mensajesInferencia, {
      conversacionId,
      vendedorId: conv.vendedor_id,
    })
    // Salvaguarda: ningún enlace ni precio que no salga de la ficha, de las
    // alternativas reales o de lo que escribió el comprador llega a guardarse.
    const { verificarRespuesta } = await import('@/lib/ia/salvaguarda')
    const verificada = verificarRespuesta(turno.texto ?? RESPALDO_SIN_TEXTO, {
      propiedad: { precio: ficha.precio },
      alternativas: contexto.alternativas,
      mensajeComprador: (historial ?? []).filter((h) => h.emisor !== 'agente_ia').map((h) => h.contenido).join('\n'),
    })
    if (verificada.reemplazada) console.warn('[IA] Respuesta reemplazada por la salvaguarda (datos no confirmados).')
    respuestaTexto = verificada.texto

    // Insertar respuesta del agente
    await admin.from('mensajes_ia').insert({
      conversacion_id: conversacionId,
      comprador_id: usuario.id,
      vendedor_id: conv.vendedor_id,
      emisor: 'agente_ia',
      contenido: respuestaTexto,
      tokens_entrada: turno.tokens.entrada,
      tokens_salida: turno.tokens.salida,
      modelo: turno.modelo,
      tool_calls: turno.herramientas.length > 0 ? JSON.stringify(turno.herramientas) : null,
    })
  } catch (errInferencia) {
    console.warn('[IA] Error en inferencia de respuesta:', errInferencia)
  }

  // Tiempo real: la bandeja del vendedor y las otras pestanas del comprador se
  // refrescan solas. Solo ids; nunca lanza.
  const { publicarEvento } = await import('@/lib/colas/publicador')
  await publicarEvento({
    tipo: 'conversacion.actualizada',
    destinatarios: [usuario.id, conv.vendedor_id],
    datos: { leadId: conv.lead_id, conversacionId },
  })

  revalidatePath('/mi-cuenta')
  return { ok: true, respuesta: respuestaTexto }
}

/**
 * El comprador retira la visita que pidió por el asistente y que el
 * propietario todavía no confirma (también si la hora ya pasó: antes no había
 * forma de quitarla de Mi cuenta).
 */
export async function retirarSolicitudVisita(
  conversacionId: string,
): Promise<{ ok: boolean; error?: string }> {
  const id = z.string().uuid().safeParse(conversacionId)
  if (!id.success) return { ok: false, error: 'Solicitud no válida' }

  const supabase = await crearClienteServidor()
  const { data } = await supabase.auth.getUser()
  const usuario = data?.user
  if (!usuario) return { ok: false, error: 'No autenticado' }
  const { data: { session } } = await supabase.auth.getSession()
  if (rolDesdeToken(session?.access_token ?? '') !== 'comprador') {
    return { ok: false, error: 'No autorizado' }
  }

  const { descartarPropuesta } = await import('@/lib/ia/propuestas')
  const retirada = await descartarPropuesta(id.data, 'comprador', usuario.id)
  if (!retirada) {
    return { ok: false, error: 'Esa solicitud ya no está pendiente.' }
  }

  revalidatePath('/mi-cuenta')
  return { ok: true }
}
