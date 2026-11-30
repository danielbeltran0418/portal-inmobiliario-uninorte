import 'server-only';
import { crearClienteAdmin } from '@/lib/supabase/cliente-admin';
import { construirSystemPrompt, DatosFichaPropiedad, lugarDeBarrio } from './prompts';
import { responderConHerramientas } from './conversar';
import type { MensajeHistorial } from './tipos';
import { MENSAJE_CONCURRENCIA } from './limites';
import { recuperarContexto } from '@/lib/rag/contexto';
import { verificarRespuesta } from './salvaguarda';
import { publicarEvento } from '@/lib/colas/publicador';

export interface ResultadoDespacho {
  conversacionId: string;
  respuestaAgente: string | null;
}

export async function procesarLeadIndividual(leadId: string): Promise<ResultadoDespacho | null> {
  const admin = crearClienteAdmin();

  // 1. Idempotencia estricta: comprobar si ya existe conversacion para este lead
  const { data: convExistente } = await admin
    .from('conversaciones_ia')
    .select('id')
    .eq('lead_id', leadId)
    .maybeSingle();

  if (convExistente) {
    return null;
  }

  // 2. Obtener datos del lead y su propiedad
  const { data: lead, error: errLead } = await admin
    .from('leads')
    .select(`
      id,
      propiedad_id,
      comprador_id,
      vendedor_id,
      mensaje,
      estado,
      propiedades (
        id,
        titulo,
        tipo_inmueble,
        operacion,
        precio,
        moneda,
        habitaciones,
        banos,
        area_m2,
        descripcion,
        barrio:barrios(nombre, ciudad)
      )
    `)
    .eq('id', leadId)
    .single();

  if (errLead || !lead) {
    console.warn('[IA] Lead no encontrado para procesamiento:', leadId);
    return null;
  }

  // 3. Crear conversacion_ia
  const { data: conv, error: errConv } = await admin
    .from('conversaciones_ia')
    .insert({
      lead_id: lead.id,
      propiedad_id: lead.propiedad_id,
      comprador_id: lead.comprador_id,
      vendedor_id: lead.vendedor_id,
      estado_conversacion: 'activa',
    })
    .select('id')
    .single();

  if (errConv || !conv) {
    console.error('[IA] Error creando conversaciones_ia:', errConv);
    return null;
  }

  // 4. Insertar mensaje inicial del comprador en mensajes_ia
  await admin.from('mensajes_ia').insert({
    conversacion_id: conv.id,
    comprador_id: lead.comprador_id,
    vendedor_id: lead.vendedor_id,
    emisor: 'comprador',
    contenido: lead.mensaje,
    tokens_entrada: 0,
    tokens_salida: 0,
    modelo: 'usuario',
  });

  // 4b. Limite de 3 conversaciones activas en 24 h (migracion 20261010000100):
  // la cuarta se crea igual -- el lead ya le llego al vendedor --, pero no se
  // paga una inferencia para una conversacion que no podria continuar.
  const { data: excede } = await admin.rpc('conversacion_excede_concurrencia', {
    p_conversacion_id: conv.id,
  });
  if (excede === true) {
    await admin.from('mensajes_ia').insert({
      conversacion_id: conv.id,
      comprador_id: lead.comprador_id,
      vendedor_id: lead.vendedor_id,
      emisor: 'agente_ia',
      contenido: MENSAJE_CONCURRENCIA,
      tokens_entrada: 0,
      tokens_salida: 0,
      modelo: 'sistema',
    });
    await avisarConversacion(lead, conv.id);
    return { conversacionId: conv.id, respuestaAgente: MENSAJE_CONCURRENCIA };
  }

  // 5. Inferencia inicial con el modelo local (Ollama), con RAG: politicas del
  // portal y propiedades parecidas recuperadas a partir del mensaje del lead.
  const prop = (lead.propiedades as unknown) as {
    titulo: string;
    tipo_inmueble: string;
    operacion: string;
    precio: number;
    moneda: string;
    habitaciones?: number | null;
    banos?: number | null;
    area_m2?: number | null;
    descripcion?: string | null;
    barrio?: { nombre: string; ciudad?: string | null } | null;
  };

  const ficha: DatosFichaPropiedad = {
    titulo: prop?.titulo ?? 'Inmueble',
    tipo_inmueble: prop?.tipo_inmueble ?? 'apartamento',
    operacion: prop?.operacion ?? 'venta',
    precio: prop?.precio ?? 0,
    moneda: prop?.moneda ?? 'COP',
    habitaciones: prop?.habitaciones,
    banos: prop?.banos,
    area_m2: prop?.area_m2,
    descripcion: prop?.descripcion,
    barrio: lugarDeBarrio(prop?.barrio),
  };

  const contexto = await recuperarContexto(admin, {
    consulta: lead.mensaje,
    propiedadId: lead.propiedad_id,
    operacion: ficha.operacion,
  });
  const systemPrompt = construirSystemPrompt(ficha, new Date(), contexto);
  const mensajes: MensajeHistorial[] = [
    { rol: 'system', contenido: systemPrompt },
    { rol: 'user', contenido: lead.mensaje },
  ];

  let respuestaTexto =
    'Hola, he recibido tu mensaje sobre esta propiedad. Con gusto atenderé tus dudas y coordinaremos una visita.';
  let tokensEntrada = 100;
  let tokensSalida = 50;
  // Si la inferencia falla queda la respuesta de contingencia, sin modelo.
  let modeloUsado = 'contingencia';
  let toolCallsStr: string | null = null;

  try {
    // Con herramientas EJECUTADAS: si el comprador pide horarios, el modelo
    // consulta la disponibilidad real antes de contestar.
    const turno = await responderConHerramientas(mensajes, {
      conversacionId: conv.id,
      vendedorId: lead.vendedor_id,
    });
    respuestaTexto = turno.texto ?? respuestaTexto;
    tokensEntrada = turno.tokens.entrada;
    tokensSalida = turno.tokens.salida;
    modeloUsado = turno.modelo;
    toolCallsStr = turno.herramientas.length > 0 ? JSON.stringify(turno.herramientas) : null;
  } catch (errInferencia) {
    console.warn(
      '[IA] Inferencia en modo contingencia:',
      errInferencia instanceof Error ? errInferencia.message : String(errInferencia)
    );
  }

  // 5b. Salvaguarda: ningún enlace ni precio que no salga de la ficha, de las
  // alternativas reales o del mensaje del comprador llega a guardarse.
  const verificada = verificarRespuesta(respuestaTexto, {
    propiedad: { precio: ficha.precio },
    alternativas: contexto.alternativas,
    mensajeComprador: lead.mensaje ?? '',
  });
  if (verificada.reemplazada) console.warn('[IA] Respuesta reemplazada por la salvaguarda (datos no confirmados).');
  respuestaTexto = verificada.texto;

  // 6. Insertar respuesta del agente en mensajes_ia
  await admin.from('mensajes_ia').insert({
    conversacion_id: conv.id,
    comprador_id: lead.comprador_id,
    vendedor_id: lead.vendedor_id,
    emisor: 'agente_ia',
    contenido: respuestaTexto,
    tokens_entrada: tokensEntrada,
    tokens_salida: tokensSalida,
    modelo: modeloUsado,
    tool_calls: toolCallsStr,
  });

  // 7. Auditoria de lead atendido
  await admin.rpc('registrar_evento_auditoria', {
    p_accion: 'ia_lead_atendido',
    p_entidad: 'conversaciones_ia',
    p_entidad_id: conv.id,
    p_actor_id: lead.comprador_id,
    p_metadatos: {
      lead_id: lead.id,
      modelo: modeloUsado,
    },
    p_ip: null,
  });

  await avisarConversacion(lead, conv.id);

  return {
    conversacionId: conv.id,
    respuestaAgente: respuestaTexto,
  };
}

/**
 * Aviso en tiempo real (Fase 4): el chat del comprador, que puede estar
 * esperando "el asistente esta preparando tu conversacion", y la bandeja del
 * vendedor se refrescan solos. Solo ids; nunca lanza.
 */
async function avisarConversacion(
  lead: { id: string; comprador_id: string; vendedor_id: string },
  conversacionId: string,
): Promise<void> {
  await publicarEvento({
    tipo: 'conversacion.actualizada',
    destinatarios: [lead.comprador_id, lead.vendedor_id],
    datos: { leadId: lead.id, conversacionId },
  });
}

export async function procesarLeadsNuevos(limite = 20): Promise<number> {
  const admin = crearClienteAdmin();

  const { data: convs } = await admin.from('conversaciones_ia').select('lead_id');
  const idsConConversacion = new Set((convs ?? []).map((c) => c.lead_id));

  const { data: leads, error } = await admin
    .from('leads')
    .select('id, propiedad_id, propiedades!inner(id)')
    .eq('estado', 'nuevo')
    .order('creado_en', { ascending: false })
    .limit(300);

  if (error || !leads || leads.length === 0) {
    return 0;
  }

  const pendientes = leads.filter((l) => !idsConConversacion.has(l.id)).slice(0, limite);

  let procesados = 0;
  for (const item of pendientes) {
    const res = await procesarLeadIndividual(item.id);
    if (res !== null) {
      procesados++;
    }
  }

  return procesados;
}