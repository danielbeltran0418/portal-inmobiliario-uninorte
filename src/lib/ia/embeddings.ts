import 'server-only';
import { ErrorIA } from './tipos';
import { configOllama } from './ollama';

/**
 * Embeddings con Ollama (/api/embed). El modelo por defecto, bge-m3, es
 * multilingüe y devuelve 1024 dimensiones: las mismas que declaran las columnas
 * vector(1024) de la migración 20261118000300. Cambiar de modelo exige una
 * migración y reindexar.
 */
export const DIMENSION_EMBEDDING = 1024;

const TIMEOUT_MS = 30_000;
/** Ollama procesa la lista en un lote; se acota para no saturar la GPU. */
const MAXIMO_POR_LOTE = 32;
/** bge-m3 admite 8192 tokens; se corta antes por caracteres, con holgura. */
const MAXIMO_CARACTERES = 6_000;

export async function calcularEmbeddings(textos: string[]): Promise<number[][]> {
  if (textos.length === 0) return [];
  if (textos.length > MAXIMO_POR_LOTE) {
    throw new ErrorIA('IA001', `Máximo ${MAXIMO_POR_LOTE} textos por lote de embeddings`);
  }
  const { url, modeloEmbeddings } = configOllama();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);

  let res: Response;
  try {
    res = await fetch(`${url}/api/embed`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: modeloEmbeddings,
        input: textos.map((t) => t.slice(0, MAXIMO_CARACTERES)),
      }),
      signal: controller.signal,
    });
  } catch (err) {
    throw new ErrorIA('IA004', 'Ollama no respondió al calcular embeddings', err);
  } finally {
    clearTimeout(timer);
  }
  if (!res.ok) throw new ErrorIA('IA004', `Ollama embeddings HTTP ${res.status}`);

  const data = (await res.json().catch(() => null)) as { embeddings?: unknown } | null;
  const vectores = data?.embeddings;
  const validos =
    Array.isArray(vectores) &&
    vectores.length === textos.length &&
    vectores.every(
      (v) => Array.isArray(v) && v.length === DIMENSION_EMBEDDING && v.every((x) => typeof x === 'number' && Number.isFinite(x))
    );
  if (!validos) {
    throw new ErrorIA('IA004', `Embeddings inválidos: se esperaban ${textos.length} vectores de ${DIMENSION_EMBEDDING}`);
  }
  return vectores as number[][];
}

export async function calcularEmbedding(texto: string): Promise<number[]> {
  const [vector] = await calcularEmbeddings([texto]);
  return vector!;
}

/** Literal de pgvector ('[0.1,0.2,...]') para pasar el vector por PostgREST. */
export function aLiteralVector(vector: number[]): string {
  return `[${vector.join(',')}]`;
}

export function modeloEmbeddings(): string {
  return configOllama().modeloEmbeddings;
}
