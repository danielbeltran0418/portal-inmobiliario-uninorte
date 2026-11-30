import { describe, it, expect, vi, beforeEach } from 'vitest'

vi.mock('server-only', () => ({}))
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }))

// Una visita propuesta por el asistente que nadie confirmaba se quedaba para
// siempre "por confirmar", aunque la hora ya hubiera pasado: ni el vendedor ni
// el comprador podían quitarla.

const filtros: [string, unknown][] = []
let filasActualizadas: { id: string }[] = [{ id: 'conv-1' }]
const rpc = vi.fn(async () => ({ error: null }))

vi.mock('@/lib/supabase/cliente-admin', () => ({
  crearClienteAdmin: () => ({
    from: () => {
      const cadena = {
        update: () => cadena,
        eq: (columna: string, valor: unknown) => {
          filtros.push([columna, valor])
          return cadena
        },
        select: async () => ({ data: filasActualizadas, error: null }),
      }
      return cadena
    },
    rpc,
  }),
}))

/** JWT sin firmar con el rol en app_metadata (rolDesdeToken solo lee el cuerpo). */
const tokenCon = (rol: string) =>
  `x.${Buffer.from(JSON.stringify({ app_metadata: { rol } })).toString('base64url')}.y`

let rolSesion = 'vendedor'
vi.mock('@/lib/supabase/cliente-servidor', () => ({
  crearClienteServidor: async () => ({
    auth: {
      getUser: async () => ({ data: { user: { id: 'usuario-1' } } }),
      getSession: async () => ({ data: { session: { access_token: tokenCon(rolSesion) } } }),
    },
  }),
}))

const { rechazarCitaPropuesta } = await import('@/app/(vendedor)/panel/leads/acciones-ia')
const { retirarSolicitudVisita } = await import('@/app/(comprador)/mi-cuenta/solicitudes/acciones-ia')

const CONV = '11111111-1111-4111-8111-111111111111'

describe('quitar una visita propuesta', () => {
  beforeEach(() => {
    filtros.length = 0
    filasActualizadas = [{ id: 'conv-1' }]
    rpc.mockClear()
  })

  it('el vendedor la rechaza solo si es SUYA y sigue en cita_propuesta; registra la auditoría', async () => {
    rolSesion = 'vendedor'
    const r = await rechazarCitaPropuesta(CONV)
    expect(r).toEqual({ ok: true })
    expect(filtros).toEqual([['id', CONV], ['vendedor_id', 'usuario-1'], ['estado_conversacion', 'cita_propuesta']])
    expect(rpc).toHaveBeenCalledWith('registrar_evento_auditoria', expect.objectContaining({ p_accion: 'ia_cita_propuesta_rechazada' }))
  })

  it('el comprador la retira filtrando por comprador_id (positivo) ', async () => {
    rolSesion = 'comprador'
    const r = await retirarSolicitudVisita(CONV)
    expect(r).toEqual({ ok: true })
    expect(filtros).toContainEqual(['comprador_id', 'usuario-1'])
    expect(rpc).toHaveBeenCalledWith('registrar_evento_auditoria', expect.objectContaining({ p_accion: 'ia_cita_propuesta_retirada' }))
  })

  it('cero filas (ajena, ya confirmada o ya quitada) es fallo, nunca "quitada", y no se audita', async () => {
    rolSesion = 'vendedor'
    filasActualizadas = []
    const r = await rechazarCitaPropuesta(CONV)
    expect(r.ok).toBe(false)
    expect(r.error).toMatch(/ya no está pendiente/)
    expect(rpc).not.toHaveBeenCalled()
  })

  it('con el rol equivocado o un id inválido no toca la base', async () => {
    rolSesion = 'comprador'
    expect(await rechazarCitaPropuesta(CONV)).toEqual({ ok: false, error: 'No autorizado' })
    rolSesion = 'vendedor'
    expect(await retirarSolicitudVisita(CONV)).toEqual({ ok: false, error: 'No autorizado' })
    expect((await rechazarCitaPropuesta('no-es-uuid')).ok).toBe(false)
    expect(filtros).toEqual([])
  })
})
