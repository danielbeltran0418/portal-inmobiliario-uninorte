import 'server-only';
import {
  MensajeHistorial,
  DefinicionHerramienta,
  RespuestaInferencia,
  OpcionesInferencia,
  ErrorIA,
} from './tipos';
import { configOllama } from './ollama';

/**
 * Inferencia con un modelo local servido por Ollama (docker-compose, servicio
 * ollama). Reemplaza a OpenAI y Gemini: nada sale de la máquina.
 *
 * Se usa la API compatible con OpenAI de Ollama (/v1/chat/completions), que
 * acepta el mismo formato de mensajes y de herramientas (function calling) que
 * ya usaban el despachador y el chat, así que el resto del módulo no cambia.
 */

/**
 * Un modelo local tarda más que una API en la nube, sobre todo en la primera
 * llamada (carga el modelo en la GPU). El despachador corre en el worker, sin
 * nadie esperando; el chat del comprador sí espera, por eso el tope no es mayor.
 */
const TIMEOUT_MS_DEFAULT = 60_000;

/** Tope de tokens de cada respuesta: acota el tiempo de GPU por llamada. */
const MAX_TOKENS_RESPUESTA_DEFAULT = 1024;

interface MensajeOpenAI {
  role: string;
  content: string | null;
  name?: string;
  tool_call_id?: string;
  tool_calls?: unknown[];
}

function formatearMensajes(mensajes: MensajeHistorial[]): MensajeOpenAI[] {
  return mensajes.map((m) => {
    const res: MensajeOpenAI = { role: m.rol, content: m.contenido };
    if (m.nombre) res.name = m.nombre;
    if (m.tool_call_id) res.tool_call_id = m.tool_call_id;
    if (m.tool_calls && m.tool_calls.length > 0) res.tool_calls = m.tool_calls;
    return res;
  });
}

export async function ejecutarInferenciaIA(
  mensajes: MensajeHistorial[],
  herramientas: DefinicionHerramienta[] = [],
  opciones: OpcionesInferencia = {}
): Promise<RespuestaInferencia> {
  const { url, modeloChat } = configOllama();
  const modelo = opciones.model ?? modeloChat;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), opciones.timeoutMs ?? TIMEOUT_MS_DEFAULT);

  const payload: Record<string, unknown> = {
    model: modelo,
    messages: formatearMensajes(mensajes),
    temperature: opciones.temperature ?? 0.2,
    max_tokens: opciones.maxTokens ?? MAX_TOKENS_RESPUESTA_DEFAULT,
    stream: false,
  };
  if (herramientas.length > 0) {
    payload.tools = herramientas;
    payload.tool_choice = 'auto';
  }
  if (opciones.esquemaRespuesta) {
    payload.response_format = {
      type: 'json_schema',
      json_schema: { name: 'respuesta', schema: opciones.esquemaRespuesta },
    };
  }

  let res: Response;
  try {
    res = await fetch(`${url}/v1/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal: controller.signal,
    });
  } catch (err) {
    clearTimeout(timer);
    const motivo = controller.signal.aborted ? 'tiempo agotado' : 'sin conexión';
    throw new ErrorIA('IA004', `Ollama no respondió (${motivo})`, err);
  }

  if (!res.ok) {
    clearTimeout(timer);
    // El cuerpo puede repetir el prompt: solo el estado va al mensaje.
    throw new ErrorIA('IA004', `Ollama HTTP ${res.status}`);
  }

  // El tope cubre también la lectura del cuerpo: una respuesta que se cuelga a
  // mitad no puede bloquear la llamada indefinidamente.
  const data = await res.json().catch(() => null).finally(() => clearTimeout(timer));
  const message = data?.choices?.[0]?.message;
  if (!message) throw new ErrorIA('IA004', 'Respuesta de Ollama sin mensaje');

  return {
    texto: typeof message.content === 'string' && message.content.trim() ? message.content : null,
    tool_calls: (message.tool_calls as RespuestaInferencia['tool_calls']) || [],
    tokens: {
      prompt_tokens: data.usage?.prompt_tokens ?? 0,
      completion_tokens: data.usage?.completion_tokens ?? 0,
      total_tokens: data.usage?.total_tokens ?? 0,
    },
    modeloUtilizado: modelo,
    proveedor: 'ollama',
  };
}
