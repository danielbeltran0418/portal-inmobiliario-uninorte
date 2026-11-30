import { describe, it, expect, vi, beforeEach } from 'vitest'
import type { SupabaseClient } from '@supabase/supabase-js'

vi.mock('server-only', () => ({}))
vi.mock('@/lib/ia/embeddings', () => ({
  calcularEmbedding: vi.fn(),
  aLiteralVector: (vector: number[]) => `[${vector.join(',')}]`,
}))

import { calcularEmbedding } from '@/lib/ia/embeddings'
import {
  MAXIMO_RESULTADOS_SEMANTICOS,
  rankingSemantico,
  SIMILITUD_MIN_CATALOGO,
} from '@/lib/catalogo/semantica'

function clienteFalso(rpc: ReturnType<typeof vi.fn>) {
  return { rpc } as unknown as SupabaseClient
}

describe('rankingSemantico', () => {
  beforeEach(() => {
    vi.mocked(calcularEmbedding).mockReset()
    vi.mocked(calcularEmbedding).mockResolvedValue([0.1, 0.2])
  })

  it('sin texto devuelve null sin embeber ni consultar', async () => {
    const rpc = vi.fn()

    await expect(rankingSemantico(clienteFalso(rpc), undefined)).resolves.toBeNull()
    await expect(rankingSemantico(clienteFalso(rpc), '')).resolves.toBeNull()
    expect(calcularEmbedding).not.toHaveBeenCalled()
    expect(rpc).not.toHaveBeenCalled()
  })

  it('con texto devuelve un Map id -> similitud y consulta con el umbral y el límite del catálogo', async () => {
    const rpc = vi.fn().mockResolvedValue({
      data: [
        { propiedad_id: 'a', similitud: 0.7 },
        { propiedad_id: 'b', similitud: 0.5 },
      ],
      error: null,
    })

    const ranking = await rankingSemantico(clienteFalso(rpc), 'apartamento iluminado')

    expect(calcularEmbedding).toHaveBeenCalledWith('apartamento iluminado')
    expect(rpc).toHaveBeenCalledWith('buscar_propiedades_semanticas', {
      p_embedding: '[0.1,0.2]',
      p_limite: 200,
      p_similitud_min: SIMILITUD_MIN_CATALOGO,
    })
    expect(MAXIMO_RESULTADOS_SEMANTICOS).toBe(200)
    expect(ranking).toEqual(
      new Map([
        ['a', 0.7],
        ['b', 0.5],
      ]),
    )
  })

  it('si el rpc devuelve error, devuelve null', async () => {
    const rpc = vi.fn().mockResolvedValue({ data: null, error: { message: 'fallo' } })

    await expect(rankingSemantico(clienteFalso(rpc), 'casa')).resolves.toBeNull()
  })

  it('si calcularEmbedding lanza, devuelve null', async () => {
    vi.mocked(calcularEmbedding).mockRejectedValue(new Error('Ollama caído'))
    const rpc = vi.fn()

    await expect(rankingSemantico(clienteFalso(rpc), 'casa')).resolves.toBeNull()
    expect(rpc).not.toHaveBeenCalled()
  })

  it('sin datos y sin error devuelve un Map vacío', async () => {
    const rpc = vi.fn().mockResolvedValue({ data: null, error: null })

    await expect(rankingSemantico(clienteFalso(rpc), 'casa')).resolves.toEqual(new Map())
  })
})
