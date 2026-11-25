import 'server-only';
import { ejecutarInferenciaIA } from './cliente';
import { obtenerFranjasLibresVendedor, procesarSolicitudFranja } from './agendamiento';
import { calificarLeadConversacion } from './calificacion';
import { claveDia, claveHora, formatearDia, formatearFechaHora } from '@/lib/fechas/formato';
import {
  DIAS_SEMANA,
  PERIODOS_DIA,
  ErrorIA,
  EsquemaCalificarLead,
  EsquemaConsultarDisponibilidad,
  EsquemaProponerCita,
  HERRAMIENTAS_IA,
  type LlamadaHerramienta,
  type MensajeHistorial,
} from './tipos';

/**
 * Turno del asistente con ACCIONES: consultar_disponibilidad, proponer_cita y
 * calificar_lead.
 *
 * Antes nadie las ejecutaba (el comprador leía "Invocando la función
 * consultar_disponibilidad..." o "Mensaje procesado con éxito"), y además las
 * llamadas nativas a herramientas de qwen2.5:7b llegaban rotas: la etiqueta
 * <tool_call> salía como "lóg" y Ollama devolvía la llamada como texto.
 *
 * Por eso el modelo responde con SALIDA ESTRUCTURADA: Ollama le impone un
 * esquema JSON {accion, mensaje, ...argumentos} mientras genera, así que la
 * respuesta siempre es válida. Si la acción no es "responder", se ejecuta, el
 * resultado vuelve al modelo y se repite hasta que responda al comprador.
 *
 * El vendedor y la conversación salen SIEMPRE del contexto del servidor, nunca
 * de los argumentos del modelo: lo que escribe el comprador puede influir en
 * esos argumentos.
 */

/** Rondas de herramientas antes de exigir una respuesta final sin ellas. */
export const MAXIMO_RONDAS_HERRAMIENTAS = 3;
/** Franjas que se le muestran al modelo: suficientes para elegir, sin inflar el prompt. */
const MAXIMO_FRANJAS = 8;

export interface ContextoHerramientas {
  conversacionId: string;
  vendedorId: string;
}

export interface HerramientaEjecutada {
  nombre: string;
  argumentos: unknown;
  resultado: unknown;
}

export interface ResultadoTurno {
  /** null si el modelo no dejó texto útil: quien llama pone el respaldo. */
  texto: string | null;
  tokens: { entrada: number; salida: number };
  modelo: string;
  herramientas: HerramientaEjecutada[];
}

const NOMBRES_HERRAMIENTAS = HERRAMIENTAS_IA.map((h) => h.function.name);
const PATRON_NARRACION = new RegExp(
  `invoca(?:ndo|r|ré|re)?\\b.*\\b(?:funci[oó]n|herramienta)|tool_call|${NOMBRES_HERRAMIENTAS.join('|')}`,
  'i'
);

/**
 * Quita las líneas en las que el modelo narra la llamada ("Invocando la
 * función `consultar_disponibilidad`...") en vez de hacerla: no le dicen nada
 * al comprador y exponen el mecanismo interno.
 */
export function limpiarNarracionHerramientas(texto: string): string {
  // El chat muestra texto plano: las listas HTML que a veces escribe el modelo
  // pasan a líneas con guion y el resto de etiquetas se quita.
  const plano = texto
    .replace(/<li[^>]*>/gi, '\n- ')
    .replace(/<\/(?:ul|ol|p|div)>|<br\s*\/?>/gi, '\n')
    .replace(/<\/?[a-z][^>]*>/gi, '');
  return plano
    .split('\n')
    .map((linea) => linea.trimEnd())
    .filter((linea) => !/^\s*-\s*$/.test(linea))
    .filter((linea) => !PATRON_NARRACION.test(linea))
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

const ACCION_RESPONDER = 'responder';
/** Argumentos que el esquema admite; "" o 0 significan "no aplica". */
const CAMPOS_ARGUMENTOS = ['dia', 'hora', 'periodo', 'dias', 'inicio_iso', 'decision', 'razon'] as const;

/** Esquema de cada respuesta del modelo: solo admite las acciones permitidas en esa ronda. */
export function esquemaTurno(permitidas: string[]): Record<string, unknown> {
  return {
    type: 'object',
    properties: {
      accion: { type: 'string', enum: permitidas },
      mensaje: { type: 'string' },
      dia: { type: 'string', enum: ['', ...DIAS_SEMANA] },
      periodo: { type: 'string', enum: ['', ...PERIODOS_DIA] },
      hora: { type: 'string' },
      dias: { type: 'integer' },
      inicio_iso: { type: 'string' },
      decision: { type: 'string', enum: ['', 'aceptado', 'descartado'] },
      razon: { type: 'string' },
    },
    required: ['accion', 'mensaje'],
  };
}

const INSTRUCCIONES_FORMATO = `### FORMATO DE RESPUESTA (OBLIGATORIO)
Responde SIEMPRE con un objeto JSON con "accion" y "mensaje":
- "responder": "mensaje" es lo que le escribes al comprador, en texto plano (sin HTML ni markdown). Es lo único que el comprador lee.
- "consultar_disponibilidad": consulta las franjas libres del propietario. Si el comprador pidió un día de la semana, ponlo en "dia" (por ejemplo "martes"); si pidió una hora, ponla en "hora" en formato 24 h (por ejemplo "16:00" para las 4 de la tarde); si pidió una parte del día, ponla en "periodo" ("mañana", "tarde" o "noche"). Si el resultado trae "resumen", respóndele al comprador lo que dice. Deja "mensaje" vacío.
- "proponer_cita": SOLO cuando el comprador ya confirmó una franja concreta. Pon en "inicio_iso" el inicio_iso EXACTO de esa franja, tal como lo devolvió consultar_disponibilidad. Deja "mensaje" vacío.
- "calificar_lead": pon "decision" ("aceptado" o "descartado") y "razon". Deja "mensaje" vacío.
Tras cada acción recibirás su RESULTADO INTERNO; con él decide la siguiente acción o responde al comprador. Nunca le afirmes al comprador que un horario está libre sin haberlo consultado, ni que una visita quedó confirmada, agendada o reservada si proponer_cita no lo devolvió en este mismo turno: antes de eso, solo está disponible.`;

/**
 * La respuesta estructurada como una llamada a herramienta, o el texto para el
 * comprador. Si no es JSON (el Ollama falso de la CI responde texto plano), es
 * texto. Los campos vacíos del esquema no se pasan como argumentos.
 */
function interpretarTurno(texto: string | null): { llamada: LlamadaHerramienta | null; mensaje: string | null } {
  if (!texto) return { llamada: null, mensaje: null };
  let turno: Record<string, unknown>;
  try {
    turno = JSON.parse(texto) as Record<string, unknown>;
  } catch {
    return { llamada: null, mensaje: texto };
  }
  if (turno === null || typeof turno !== 'object' || typeof turno.accion !== 'string') return { llamada: null, mensaje: null };
  if (turno.accion === ACCION_RESPONDER) {
    return { llamada: null, mensaje: typeof turno.mensaje === 'string' ? turno.mensaje : null };
  }
  if (!NOMBRES_HERRAMIENTAS.includes(turno.accion)) return { llamada: null, mensaje: null };
  const argumentos = Object.fromEntries(
    CAMPOS_ARGUMENTOS.filter((c) => turno[c] !== undefined && turno[c] !== '' && turno[c] !== 0).map((c) => [c, turno[c]])
  );
  return {
    llamada: { id: `accion-${turno.accion}`, type: 'function', function: { name: turno.accion, arguments: JSON.stringify(argumentos) } },
    mensaje: null,
  };
}

function argumentosDe(llamada: LlamadaHerramienta): unknown {
  try {
    return JSON.parse(llamada.function.arguments || '{}');
  } catch {
    return null;
  }
}

/**
 * Hora que pidió el comprador, en HH:MM de 24 h, o null. qwen2.5:7b a veces
 * consulta el día sin la hora ("el martes a las 4 de la tarde" → solo
 * "martes") y luego no encuentra la franja en la lista: la hora la saca el
 * código del propio mensaje. Solo se reconoce una hora con contexto ("a las",
 * ":", "a. m./p. m.", "de la tarde"), para no confundirla con fechas, precios
 * o habitaciones.
 */
export function horaMencionada(texto: string): string | null {
  const t = texto.toLowerCase();
  const m =
    /\blas?\s+(\d{1,2})(?::([0-5]\d))?\s*(?:h\b)?\s*(?:de la (mañana|manana|tarde|noche)|([ap])\.?\s*m\b\.?)?/.exec(t) ??
    /\b(\d{1,2}):([0-5]\d)\s*(?:de la (mañana|manana|tarde|noche)|([ap])\.?\s*m\b\.?)?/.exec(t) ??
    /\b(\d{1,2})()\s*(?:de la (mañana|manana|tarde|noche)|([ap])\.?\s*m\b\.?)/.exec(t);
  if (!m) return null;
  let hora = Number(m[1]);
  const minutos = m[2] ? Number(m[2]) : 0;
  const periodo = m[3] ?? (m[4] ? `${m[4]}m` : null);
  if (hora > 23) return null;
  if (periodo === 'tarde' || periodo === 'noche' || periodo === 'pm') {
    if (hora < 12) hora += 12;
  } else if (periodo === 'mañana' || periodo === 'manana' || periodo === 'am') {
    if (hora === 12) hora = 0;
  } else if (hora >= 1 && hora <= 6) {
    // "a las 4" sin más: una visita a esa hora es de la tarde, no de madrugada.
    hora += 12;
  }
  return `${String(hora).padStart(2, '0')}:${String(minutos).padStart(2, '0')}`;
}

/**
 * qwen2.5:7b a veces anuncia la lista ("Aquí te las presento:") y termina ahí.
 * Si la respuesta acaba en ":" y en este turno se consultó la disponibilidad,
 * se completa con las franjas reales de esa consulta. Sin consulta, no se toca.
 */
function completarListaCortada(texto: string, herramientas: HerramientaEjecutada[]): string {
  if (!texto.trimEnd().endsWith(':')) return texto;
  const consulta = [...herramientas].reverse().find((h) => h.nombre === 'consultar_disponibilidad');
  const franjas = (consulta?.resultado as { franjas?: { etiqueta: string }[] } | undefined)?.franjas ?? [];
  if (franjas.length === 0) return texto;
  return `${texto.trimEnd()}\n${franjas.map((f) => `- ${f.etiqueta}`).join('\n')}`;
}

/** Parte del día que nombró el comprador ("en la mañana", "por la tarde"), o null. */
export function periodoMencionado(texto: string): (typeof PERIODOS_DIA)[number] | null {
  const m = /\b(?:en|por|de) la (mañana|manana|tarde|noche)\b/i.exec(texto);
  if (!m) return null;
  const p = m[1]!.toLowerCase();
  return p === 'manana' ? 'mañana' : (p as (typeof PERIODOS_DIA)[number]);
}

/** Si la franja cae en esa parte del día, en hora de Colombia. */
function enPeriodo(inicio: string, periodo: (typeof PERIODOS_DIA)[number]): boolean {
  const hora = Number(claveHora(inicio).slice(0, 2));
  return periodo === 'mañana' ? hora < 12 : periodo === 'tarde' ? hora >= 12 && hora < 18 : hora >= 18;
}

/** Día de la semana que nombró el comprador (con o sin tilde), o null. */
export function diaMencionado(texto: string): (typeof DIAS_SEMANA)[number] | null {
  const t = texto.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
  return DIAS_SEMANA.find((d) => new RegExp(`\\b${d.normalize('NFD').replace(/[̀-ͯ]/g, '')}\\b`).test(t)) ?? null;
}

/**
 * Día y hora que pidió el comprador. Manda su ÚLTIMO mensaje; si ese solo
 * confirma ("sí, confírmala"), el anterior que nombró una hora. Así no se
 * reutiliza una hora vieja cuando cambia de idea ("mejor el jueves").
 */
export function pedidoDelComprador(
  mensajes: MensajeHistorial[]
): { dia: string | null; hora: string | null; periodo: string | null } {
  const delComprador = mensajes.filter((m) => m.rol === 'user').map((m) => m.contenido).reverse();
  const ultimo = delComprador[0] ?? '';
  const de = (t: string) => ({ dia: diaMencionado(t), hora: horaMencionada(t), periodo: periodoMencionado(t) });
  if (diaMencionado(ultimo) || horaMencionada(ultimo) || periodoMencionado(ultimo)) return de(ultimo);
  const conHora = delComprador.find((t) => horaMencionada(t) !== null);
  return conHora ? de(conHora) : { dia: null, hora: null, periodo: null };
}

const franjaComoDato = (f: { inicio: string }) => ({ inicio_iso: f.inicio, etiqueta: formatearFechaHora(f.inicio) });

/** La franja libre que coincide con el día (si lo hay) y la hora pedidos, o undefined. */
async function franjaPedida(
  vendedorId: string,
  pedido: { dia: string | null; hora: string | null }
): Promise<{ inicio: string } | undefined> {
  if (!pedido.hora) return undefined;
  const franjas = await obtenerFranjasLibresVendedor(vendedorId, 14);
  return franjas.find(
    (f) => claveHora(f.inicio) === pedido.hora && (!pedido.dia || formatearDia(f.inicio).startsWith(pedido.dia))
  );
}

/** Franjas de un mismo día que se muestran cuando el comprador no pidió un día. */
const MAXIMO_FRANJAS_POR_DIA = 2;

/**
 * Sin un día pedido, las primeras 8 franjas en orden suelen ser todas de hoy y
 * mañana. Repartirlas (2 por día) le da al comprador varios días para elegir.
 */
function repartirPorDia<T extends { inicio: string }>(franjas: T[]): T[] {
  const porDia = new Map<string, number>();
  const elegidas: T[] = [];
  for (const f of franjas) {
    const clave = claveDia(f.inicio);
    const usadas = porDia.get(clave) ?? 0;
    if (usadas >= MAXIMO_FRANJAS_POR_DIA) continue;
    porDia.set(clave, usadas + 1);
    elegidas.push(f);
    if (elegidas.length === MAXIMO_FRANJAS) break;
  }
  return elegidas;
}

/** Ejecuta UNA herramienta pedida por el modelo. Nunca lanza: los errores vuelven como datos. */
export async function ejecutarHerramienta(
  llamada: LlamadaHerramienta,
  contexto: ContextoHerramientas
): Promise<unknown> {
  const argumentos = argumentosDe(llamada);
  try {
    switch (llamada.function.name) {
      case 'consultar_disponibilidad': {
        const a = EsquemaConsultarDisponibilidad.safeParse(argumentos ?? {});
        if (!a.success) return { error: 'Argumentos inválidos para consultar_disponibilidad.' };
        const todas = await obtenerFranjasLibresVendedor(contexto.vendedorId, a.data.dias);
        const { dia, hora, periodo } = a.data;
        // Día y parte del día se miran en hora de Colombia.
        const franjas = todas
          .filter((f) => !dia || formatearDia(f.inicio).startsWith(dia))
          .filter((f) => !periodo || enPeriodo(f.inicio, periodo));
        // "el lunes en la mañana": cómo se nombra lo que pidió, para el resumen.
        const pedido = [dia ? `el ${dia}` : '', periodo ? `en la ${periodo}` : ''].filter(Boolean).join(' ');
        if (franjas.length === 0) {
          return {
            franjas: [],
            ...(pedido ? { resumen: `NO hay franjas libres ${pedido} en los próximos ${a.data.dias} días.` } : {}),
            mensaje: pedido
              ? `El propietario no tiene horarios disponibles ${pedido} en los próximos ${a.data.dias} días. Dilo y ofrece consultar otro día u hora.`
              : `El propietario no tiene horarios disponibles en los próximos ${a.data.dias} días. Dilo con honestidad y no propongas horarios.`,
          };
        }
        // Con un pedido concreto, el resultado trae la respuesta ya redactada:
        // qwen2.5:7b decía "no hay en la mañana" con esas franjas delante.
        const resumen = pedido && !hora
          ? {
              resumen: `SÍ hay ${franjas.length} franjas libres ${pedido}: ${franjas
                .slice(0, MAXIMO_FRANJAS)
                .map((f) => formatearFechaHora(f.inicio))
                .join('; ')}.`,
            }
          : {};
        const aDato = franjaComoDato;
        const lista = (dia ? franjas.slice(0, MAXIMO_FRANJAS) : repartirPorDia(franjas)).map(aDato);
        if (hora) {
          // La coincidencia la decide el código: el modelo leía mal la lista y
          // negaba franjas que tenía delante.
          const pedida = franjas.find((f) => claveHora(f.inicio) === hora);
          return {
            franja_pedida: pedida ? aDato(pedida) : null,
            franjas: lista,
            instruccion: pedida
              ? `La franja pedida ESTÁ libre: "${formatearFechaHora(pedida.inicio)}". Díselo al comprador con esa etiqueta exacta y pregúntale si la confirma; todavía NO está reservada, no digas que la confirmaste. Si ya la confirmó, usa proponer_cita con inicio_iso "${pedida.inicio}".`
              : 'La hora pedida NO está libre. Díselo y ofrece algunas de estas franjas con su etiqueta.',
          };
        }
        return {
          ...resumen,
          franjas: lista,
          total: franjas.length,
          instruccion: pedido
            ? 'Responde con el resumen: dile al comprador que SÍ hay franjas y ofrécelas con su etiqueta. Para reservar una que confirme, llama proponer_cita con su inicio_iso exacto.'
            : 'Ofrece estas franjas al comprador usando su etiqueta. Para reservar una, llama proponer_cita con su inicio_iso exacto.',
        };
      }
      case 'proponer_cita': {
        const a = EsquemaProponerCita.safeParse(argumentos);
        if (!a.success) return { error: 'Falta inicio_iso: consulta primero la disponibilidad y usa una de sus franjas.' };
        const r = await procesarSolicitudFranja(contexto.conversacionId, a.data.inicio_iso);
        return {
          resultado: r.tipo,
          etiqueta: formatearFechaHora(r.inicioIso),
          mensaje:
            r.tipo === 'confirmada'
              ? 'La visita quedó reservada. La dirección exacta se le mostrará al comprador en el portal dos horas antes.'
              : 'La solicitud quedó enviada al propietario, que la confirma desde su panel. Dile al comprador que recibirá la confirmación.',
        };
      }
      case 'calificar_lead': {
        const a = EsquemaCalificarLead.safeParse(argumentos);
        if (!a.success) return { error: 'Argumentos inválidos para calificar_lead.' };
        const r = await calificarLeadConversacion(contexto.conversacionId, a.data.decision, a.data.razon);
        return { ok: r.ok, decision: r.decision };
      }
      default:
        return { error: `Herramienta desconocida: ${llamada.function.name}` };
    }
  } catch (error) {
    if (error instanceof ErrorIA && error.codigo === 'IA002') {
      // Con las franjas reales a la vista: sin ellas, el modelo inventaba
      // alternativas (hasta un "martes 29 de noviembre", que era domingo).
      let libres: { inicio: string }[] = [];
      try {
        libres = (await obtenerFranjasLibresVendedor(contexto.vendedorId, 14)) ?? [];
      } catch {
        // Sin la lista, el error sigue siendo útil: el modelo dice que no está libre.
      }
      return {
        error: 'Esa franja no está disponible. Ofrécele al comprador SOLO estas franjas libres, con su etiqueta exacta.',
        franjas: repartirPorDia(libres).map(franjaComoDato),
      };
    }
    if (error instanceof ErrorIA && error.codigo === 'IA005') {
      return { error: 'Esta solicitud ya no admite visitas.' };
    }
    console.warn('[IA] Fallo ejecutando herramienta:', llamada.function.name, error instanceof Error ? error.name : 'error');
    return { error: 'No se pudo completar la acción en este momento.' };
  }
}

export async function responderConHerramientas(
  mensajes: MensajeHistorial[],
  contexto: ContextoHerramientas
): Promise<ResultadoTurno> {
  // Las instrucciones del formato van justo después del prompt del sistema.
  const [sistema, ...resto] = mensajes;
  const historial: MensajeHistorial[] = sistema?.rol === 'system'
    ? [sistema, { rol: 'system', contenido: INSTRUCCIONES_FORMATO }, ...resto]
    : [{ rol: 'system', contenido: INSTRUCCIONES_FORMATO }, ...mensajes];
  const herramientas: HerramientaEjecutada[] = [];
  const tokens = { entrada: 0, salida: 0 };
  let modelo = '';

  const pedido = pedidoDelComprador(mensajes);

  // Qué puede hacer el modelo en cada ronda. Sin esto, qwen2.5:7b proponía la
  // cita sin franja, volvía a consultar y acababa negando una franja libre.
  let permitidas: string[] = [ACCION_RESPONDER, ...NOMBRES_HERRAMIENTAS];

  for (let ronda = 0; ronda <= MAXIMO_RONDAS_HERRAMIENTAS; ronda++) {
    if (ronda === MAXIMO_RONDAS_HERRAMIENTAS) permitidas = [ACCION_RESPONDER];
    const r = await ejecutarInferenciaIA(historial, [], { esquemaRespuesta: esquemaTurno(permitidas) });
    tokens.entrada += r.tokens.prompt_tokens;
    tokens.salida += r.tokens.completion_tokens;
    modelo = r.modeloUtilizado;

    const { llamada, mensaje } = interpretarTurno(r.texto);
    if (!llamada) {
      const texto = completarListaCortada(mensaje ? limpiarNarracionHerramientas(mensaje) : '', herramientas);
      return { texto: texto || null, tokens, modelo, herramientas };
    }

    const nombre = llamada.function.name;
    let argumentos = argumentosDe(llamada) as Record<string, unknown>;
    if (nombre === 'consultar_disponibilidad') {
      // Lo que el modelo omitió y el comprador sí escribió se completa desde su
      // mensaje; lo que el modelo indicó se respeta.
      if (pedido.periodo && !pedido.hora) {
        // "el jueves por la tarde": el comprador pidió una parte del día, no una
        // hora. La hora que el modelo se inventa (llegó a mandar "16:00") se
        // descarta y se busca en toda la tarde.
        const { hora: _inventada, ...resto } = argumentos;
        void _inventada;
        argumentos = { ...resto, periodo: pedido.periodo };
      }
      argumentos = {
        ...(!argumentos.dia && pedido.dia ? { dia: pedido.dia } : {}),
        ...(!argumentos.hora && pedido.hora ? { hora: pedido.hora } : {}),
        ...argumentos,
      };
    }
    if (nombre === 'proponer_cita' && permitidas.includes(nombre)) {
      // La franja a reservar sale de lo que pidió el comprador, no de la fecha
      // que escribe el modelo (llegó a mandar "2022-11-29T16:00:00").
      const real = await franjaPedida(contexto.vendedorId, pedido);
      if (real) argumentos = { inicio_iso: real.inicio };
    }
    const llamadaFinal: LlamadaHerramienta = {
      ...llamada,
      function: { ...llamada.function, arguments: JSON.stringify(argumentos) },
    };
    // El "mensaje" de una acción no se muestra ni se le devuelve al modelo: el
    // modelo lo usaba para afirmar disponibilidad sin haberla consultado.
    historial.push({ rol: 'assistant', contenido: JSON.stringify({ accion: nombre, ...argumentos }) });

    let resultado: unknown;
    if (!permitidas.includes(nombre)) {
      resultado = { error: 'Esa acción no está disponible ahora. Responde al comprador con lo que ya sabes.' };
    } else if (nombre === 'proponer_cita' && !argumentos.inicio_iso) {
      resultado = {
        error:
          'Todavía no reservaste nada porque el comprador no ha confirmado una franja. Esto NO significa que el horario esté ocupado: responde al comprador con lo que devolvió consultar_disponibilidad y pregúntale si la confirma.',
      };
    } else {
      resultado = await ejecutarHerramienta(llamadaFinal, contexto);
      herramientas.push({ nombre, argumentos, resultado });
    }
    historial.push({
      rol: 'user',
      contenido: `[RESULTADO INTERNO de ${nombre}; no lo escribió el comprador]\n${JSON.stringify(resultado)}`,
    });

    // Tras consultar se puede proponer, calificar o responder; tras cualquier
    // otra cosa (o un intento no válido), solo responder.
    permitidas =
      nombre === 'consultar_disponibilidad' && herramientas.at(-1)?.nombre === nombre
        ? [ACCION_RESPONDER, 'proponer_cita', 'calificar_lead']
        : [ACCION_RESPONDER];
  }
  // Inalcanzable: la última ronda siempre retorna.
  return { texto: null, tokens, modelo, herramientas };
}
