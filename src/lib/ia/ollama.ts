import 'server-only';
import { ErrorIA } from './tipos';

/**
 * Configuración de Ollama, compartida por el chat (cliente.ts) y los
 * embeddings (embeddings.ts). La URL apunta al servicio local de docker-compose;
 * nunca a un servicio externo.
 */

const URL_POR_DEFECTO = 'http://127.0.0.1:56334';
export const MODELO_CHAT_POR_DEFECTO = 'qwen2.5:7b';
export const MODELO_EMBEDDINGS_POR_DEFECTO = 'bge-m3';

export interface ConfigOllama {
  url: string;
  modeloChat: string;
  modeloEmbeddings: string;
}

export function configOllama(): ConfigOllama {
  const url = (process.env.OLLAMA_URL?.trim() || URL_POR_DEFECTO).replace(/\/+$/, '');
  if (!/^https?:\/\/[^\s/]+$/.test(url)) {
    throw new ErrorIA('IA004', 'OLLAMA_URL no es una URL http(s) válida');
  }
  return {
    url,
    modeloChat: process.env.OLLAMA_MODELO_CHAT?.trim() || MODELO_CHAT_POR_DEFECTO,
    modeloEmbeddings: process.env.OLLAMA_MODELO_EMBEDDINGS?.trim() || MODELO_EMBEDDINGS_POR_DEFECTO,
  };
}
