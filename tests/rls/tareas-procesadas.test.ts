import { describe, it, expect, afterAll } from 'vitest'
import { randomUUID } from 'node:crypto'
import { clienteAdmin, clienteAnonimo, sesionVendedor } from './ayudantes'

// 20261118000200_tareas_procesadas: registro de idempotencia de los workers.
// Solo service_role lo usa; anon y authenticated no tienen ningún privilegio.

const admin = clienteAdmin()
const ID = `prueba:${randomUUID()}`

afterAll(async () => {
  await admin.from('tareas_procesadas').delete().eq('id', ID)
})

describe('tareas_procesadas: solo la toca el worker (service_role)', () => {
  it('service_role escribe y lee (caso positivo); un vendedor y un anónimo no leen ni escriben (42501)', async () => {
    const { error: escritura } = await admin.from('tareas_procesadas').insert({ tarea: 'lead.atender', id: ID })
    expect(escritura).toBeNull()
    const { data: leida } = await admin.from('tareas_procesadas').select('id').eq('id', ID)
    expect(leida).toEqual([{ id: ID }])

    for (const [quien, cliente] of [['vendedor', await sesionVendedor()], ['anon', clienteAnonimo()]] as const) {
      const lectura = await cliente.from('tareas_procesadas').select('id').eq('id', ID)
      expect(lectura.error?.code, `${quien} select`).toBe('42501')
      const insercion = await cliente.from('tareas_procesadas').insert({ tarea: 'lead.atender', id: `${ID}:${quien}` })
      expect(insercion.error?.code, `${quien} insert`).toBe('42501')
      const borrado = await cliente.from('tareas_procesadas').delete().eq('id', ID)
      expect(borrado.error?.code, `${quien} delete`).toBe('42501')
    }
  })

  it('la clave (tarea, id) es única: un segundo insert choca con 23505', async () => {
    const { error } = await admin.from('tareas_procesadas').insert({ tarea: 'lead.atender', id: ID })
    expect(error?.code).toBe('23505')
    // Otra tarea con el mismo id sí entra: la unicidad es por par.
    const { error: otra } = await admin.from('tareas_procesadas').insert({ tarea: 'cita.avisar', id: ID })
    expect(otra).toBeNull()
  })
})
