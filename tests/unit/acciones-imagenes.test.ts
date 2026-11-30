import { describe, it, expect, vi, beforeEach } from 'vitest'

const getUser = vi.fn()
const insertMock = vi.fn()
const resultadoExistentesMock = vi.fn()
const subirMock = vi.fn()
const borrarMock = vi.fn()
const rpcMock = vi.fn()
const resultadoOrdenMock = vi.fn()
const resultadoBorradoMock = vi.fn()
const crearClienteServidor = vi.fn()
const revalidatePath = vi.fn()
const procesarImagenMock = vi.fn()
const propiaMock = vi.fn()

// Igual que en tests/unit/accion-propiedades.test.ts: se sustituye el cliente
// de Supabase y next/cache por completo, y se mockea solo procesarImagen (no
// el modulo entero de src/lib/imagenes/procesar.ts) para conservar las
// constantes reales -- TIPOS_ACEPTADOS, TAMANO_MAXIMO_BYTES,
// MAXIMO_IMAGENES_POR_PROPIEDAD -- que son justo lo que estas pruebas
// necesitan ejercitar tal cual las usa produccion.
vi.mock('@/lib/supabase/cliente-servidor', () => ({ crearClienteServidor }))
vi.mock('next/cache', () => ({ revalidatePath }))
// Las fotos estan en R2: subirImagen() y eliminarImagen() hablan con el almacen
// de src/lib/almacenamiento. Se sustituye por uno falso con las dos operaciones
// que usan, y las aserciones miran ese almacen.
vi.mock('@/lib/almacenamiento', () => ({
  obtenerAlmacen: () => ({
    subir: (...a: unknown[]) => subirMock(...a),
    borrar: (...a: unknown[]) => borrarMock(...a),
  }),
}))
vi.mock('@/lib/imagenes/procesar', async (importarOriginal) => {
  const real = await importarOriginal<typeof import('@/lib/imagenes/procesar')>()
  return { ...real, procesarImagen: procesarImagenMock }
})

const { subirImagen, eliminarImagen, reordenarImagen } = await import(
  '@/app/(vendedor)/panel/propiedades/[id]/acciones-imagenes'
)

function clienteFalso() {
  return {
    auth: { getUser },
    from: () => ({
      // subirImagen(): .select('orden').eq('propiedad_id', id)
      // reordenarImagen(): .select('id, orden').eq('propiedad_id', id).order('orden', {...})
      select: (columnas: string) => {
        if (columnas === 'id, orden') {
          return { eq: () => ({ order: () => resultadoOrdenMock() }) }
        }
        // subirImagen(): .select('id').eq('id', ...).eq('vendedor_id', ...).maybeSingle()
        if (columnas === 'id') {
          return { eq: () => ({ eq: () => ({ maybeSingle: propiaMock }) }) }
        }
        return { eq: () => resultadoExistentesMock() }
      },
      insert: (payload: unknown) => insertMock(payload),
      // eliminarImagen(): .delete().eq('id', imagenId).select('ruta_storage')
      delete: () => ({ eq: () => ({ select: () => resultadoBorradoMock() }) }),
    }),
    rpc: (nombre: string, args: unknown) => rpcMock(nombre, args),
  }
}

function formularioDeSubida(campos: {
  propiedad_id?: string
  alt_text?: string
  archivo?: File | null
}): FormData {
  const fd = new FormData()
  if (campos.propiedad_id !== undefined) fd.append('propiedad_id', campos.propiedad_id)
  if (campos.alt_text !== undefined) fd.append('alt_text', campos.alt_text)
  if (campos.archivo) fd.append('archivo', campos.archivo)
  return fd
}

function archivoValido(bytes = 10): File {
  return new File([new Uint8Array(bytes)], 'foto.jpg', { type: 'image/jpeg' })
}

describe('subirImagen', () => {
  beforeEach(() => {
    getUser.mockReset().mockResolvedValue({ data: { user: { id: 'vendedor-1' } } })
    insertMock.mockReset().mockResolvedValue({ error: null })
    resultadoExistentesMock.mockReset().mockResolvedValue({ data: [] })
    subirMock.mockReset().mockResolvedValue(undefined)
    borrarMock.mockReset().mockResolvedValue([])
    procesarImagenMock.mockReset().mockResolvedValue(Buffer.from('webp-procesado'))
    propiaMock.mockReset().mockResolvedValue({ data: { id: 'prop-1' } })
    crearClienteServidor.mockReset().mockResolvedValue(clienteFalso())
    revalidatePath.mockReset()
  })

  // Exigido explicitamente: un tipo no aceptado o un archivo demasiado
  // grande se rechazan ANTES de procesar (y antes de tocar la base).
  it('rechaza un tipo de archivo no aceptado sin llamar a procesarImagen ni a la base', async () => {
    const archivo = new File([new Uint8Array(10)], 'foto.gif', { type: 'image/gif' })
    const r = await subirImagen(
      {},
      formularioDeSubida({ propiedad_id: 'prop-1', alt_text: 'Fachada de la casa', archivo }),
    )

    expect(r.error).toBe('Solo se aceptan imagenes JPG, PNG o WebP.')
    expect(procesarImagenMock).not.toHaveBeenCalled()
    expect(crearClienteServidor).not.toHaveBeenCalled()
  })

  it('rechaza un archivo que supera los 5 MB sin llamar a procesarImagen ni a la base', async () => {
    const archivo = new File([new Uint8Array(5 * 1024 * 1024 + 1)], 'foto.jpg', { type: 'image/jpeg' })
    const r = await subirImagen(
      {},
      formularioDeSubida({ propiedad_id: 'prop-1', alt_text: 'Fachada de la casa', archivo }),
    )

    expect(r.error).toBe('La imagen supera los 5 MB.')
    expect(procesarImagenMock).not.toHaveBeenCalled()
    expect(crearClienteServidor).not.toHaveBeenCalled()
  })

  // Exigido explicitamente: un alt_text de menos de 5 caracteres se rechaza.
  it('rechaza un alt_text de menos de 5 caracteres', async () => {
    const r = await subirImagen(
      {},
      formularioDeSubida({ propiedad_id: 'prop-1', alt_text: 'hola', archivo: archivoValido() }),
    )

    expect(r.error).toBe('Describe la foto en al menos 5 caracteres.')
    expect(procesarImagenMock).not.toHaveBeenCalled()
    expect(crearClienteServidor).not.toHaveBeenCalled()
  })

  it('sin propiedad_id o sin archivo valido, pide elegir una imagen', async () => {
    const r = await subirImagen(
      {},
      formularioDeSubida({ alt_text: 'Fachada de la casa', archivo: archivoValido() }),
    )
    expect(r.error).toBe('Elige una imagen.')
  })

  it('sin usuario autenticado responde el mensaje generico', async () => {
    getUser.mockResolvedValue({ data: { user: null } })

    const r = await subirImagen(
      {},
      formularioDeSubida({ propiedad_id: 'prop-1', alt_text: 'Fachada de la casa', archivo: archivoValido() }),
    )

    expect(r.error).toBeTruthy()
    expect(insertMock).not.toHaveBeenCalled()
  })

  // L2: la subida va con service_role, asi que la pertenencia se comprueba
  // antes de procesar o subir nada.
  it('una propiedad ajena no llega a procesarse ni a subirse', async () => {
    propiaMock.mockResolvedValue({ data: null })

    const r = await subirImagen(
      {},
      formularioDeSubida({ propiedad_id: 'prop-ajena', alt_text: 'Fachada de la casa', archivo: archivoValido() }),
    )

    expect(r.error).toBeTruthy()
    expect(procesarImagenMock).not.toHaveBeenCalled()
    expect(subirMock).not.toHaveBeenCalled()
  })

  it('si la base corta por el tope de fotos (IM001), borra el archivo subido y lo dice', async () => {
    insertMock.mockResolvedValue({ error: { code: 'IM001' } })

    const r = await subirImagen(
      {},
      formularioDeSubida({ propiedad_id: 'prop-1', alt_text: 'Fachada de la casa', archivo: archivoValido() }),
    )

    expect(r.error).toMatch(/12 fotos/)
    expect(borrarMock).toHaveBeenCalled()
  })

  it('con 12 imagenes ya subidas, rechaza la 13a sin procesar ni subir a Storage', async () => {
    resultadoExistentesMock.mockResolvedValue({
      data: Array.from({ length: 12 }, (_, i) => ({ orden: i })),
    })

    const r = await subirImagen(
      {},
      formularioDeSubida({ propiedad_id: 'prop-1', alt_text: 'Fachada de la casa', archivo: archivoValido() }),
    )

    expect(r.error).toBe('Maximo 12 fotos por propiedad.')
    expect(procesarImagenMock).not.toHaveBeenCalled()
    expect(subirMock).not.toHaveBeenCalled()
  })

  // Hallazgo Importante de la revision final de rama: el codigo anterior
  // asignaba `orden: count ?? 0`, correcto solo mientras nunca se borre nada
  // del medio. Estas dos pruebas fijan el reemplazo (max(orden) + 1) tanto en
  // el caso sin huecos como en el caso que reproduce el bug real.
  it('sin imagenes previas, la primera sube con orden 0', async () => {
    resultadoExistentesMock.mockResolvedValue({ data: [] })

    const r = await subirImagen(
      {},
      formularioDeSubida({ propiedad_id: 'prop-1', alt_text: 'Fachada de la casa', archivo: archivoValido() }),
    )

    expect(r).toEqual({})
    const payload = insertMock.mock.calls[0]![0] as Record<string, unknown>
    expect(payload.orden).toBe(0)
  })

  // LA REPRODUCCION EXACTA DEL HALLAZGO: subir 3 (orden 0,1,2), borrar la del
  // medio (quedan 0 y 2 -- CUENTA 2, pero el orden mas alto sigue siendo 2).
  // Con `orden: count`, la 4a foto habria entrado con orden 2, EMPATADA con
  // la que ya tenia ese valor. Con max(orden) + 1, entra con 3: sin hueco que
  // reutilizar mal.
  it('con huecos por un borrado (orden 0 y 2, sin el 1), la siguiente usa max+1 = 3, no la cuenta (2)', async () => {
    resultadoExistentesMock.mockResolvedValue({ data: [{ orden: 0 }, { orden: 2 }] })

    const r = await subirImagen(
      {},
      formularioDeSubida({ propiedad_id: 'prop-1', alt_text: 'Fachada de la casa', archivo: archivoValido() }),
    )

    expect(r).toEqual({})
    const payload = insertMock.mock.calls[0]![0] as Record<string, unknown>
    expect(payload.orden).toBe(3)
    expect(payload.orden).not.toBe(2)
  })

  it('si procesarImagen lanza, responde el mensaje de procesamiento y no sube nada', async () => {
    procesarImagenMock.mockRejectedValue(new Error('sharp revento'))

    const r = await subirImagen(
      {},
      formularioDeSubida({ propiedad_id: 'prop-1', alt_text: 'Fachada de la casa', archivo: archivoValido() }),
    )

    expect(r.error).toBe('No pudimos procesar esa imagen. Prueba con otra.')
    expect(subirMock).not.toHaveBeenCalled()
    expect(insertMock).not.toHaveBeenCalled()
  })

  // La ruta generada debe empezar por el uid del vendedor: es lo que exige
  // Antes lo exigia la RLS de Storage (storage_propiedades_escritura); ahora lo
  // exige validar_ruta_imagen en la base y el propio servidor al generar la ruta.
  it('sube con una ruta que empieza por <uid>/<propiedad_id>/ y termina en .webp', async () => {
    const r = await subirImagen(
      {},
      formularioDeSubida({ propiedad_id: 'prop-1', alt_text: 'Fachada de la casa', archivo: archivoValido() }),
    )

    expect(r).toEqual({})
    const [ruta] = subirMock.mock.calls[0]!
    expect(ruta).toMatch(/^vendedor-1\/prop-1\/[0-9a-f-]{36}\.webp$/)
    const payload = insertMock.mock.calls[0]![0] as Record<string, unknown>
    expect(payload.ruta_storage).toBe(ruta)
    expect(revalidatePath).toHaveBeenCalledWith('/panel/propiedades/prop-1')
  })

  it('si falla la subida a R2, responde el mensaje generico y no inserta la fila', async () => {
    subirMock.mockRejectedValue(new Error('R2 no responde'))

    const r = await subirImagen(
      {},
      formularioDeSubida({ propiedad_id: 'prop-1', alt_text: 'Fachada de la casa', archivo: archivoValido() }),
    )

    expect(r.error).toBeTruthy()
    expect(insertMock).not.toHaveBeenCalled()
  })

  // El camino huerfano que documenta el brief: si el INSERT falla (por
  // ejemplo, RLS -- propiedadId no es del vendedor), el archivo YA subido a
  // Storage se borra a mano, porque el trigger de limpieza solo se dispara
  // al borrar una FILA, y aqui nunca llego a haber fila.
  it('si el INSERT falla, borra el archivo huerfano de Storage y responde el mensaje generico', async () => {
    insertMock.mockResolvedValue({ error: { code: '42501' } })

    const r = await subirImagen(
      {},
      formularioDeSubida({ propiedad_id: 'prop-ajena', alt_text: 'Fachada de la casa', archivo: archivoValido() }),
    )

    expect(r.error).toBeTruthy()
    expect(borrarMock).toHaveBeenCalledTimes(1)
    const [[rutaBorrada]] = borrarMock.mock.calls[0] as [string[]]
    expect(rutaBorrada).toMatch(/^vendedor-1\/prop-ajena\//)
  })

  it('sube correctamente, revalida la ruta del panel y no borra nada de Storage', async () => {
    const r = await subirImagen(
      {},
      formularioDeSubida({ propiedad_id: 'prop-1', alt_text: 'Fachada de la casa', archivo: archivoValido() }),
    )

    expect(r).toEqual({})
    expect(borrarMock).not.toHaveBeenCalled()
    expect(revalidatePath).toHaveBeenCalledWith('/panel/propiedades/prop-1')
  })
})

describe('eliminarImagen', () => {
  beforeEach(() => {
    resultadoBorradoMock.mockReset().mockResolvedValue({ data: [{ ruta_storage: 'vendedor-1/prop-1/a.webp' }], error: null })
    borrarMock.mockReset().mockResolvedValue(['vendedor-1/prop-1/a.webp'])
    crearClienteServidor.mockReset().mockResolvedValue(clienteFalso())
    revalidatePath.mockReset()
  })

  it('si RLS filtra todas las filas (no es tuya), responde el mensaje generico y no toca Storage', async () => {
    resultadoBorradoMock.mockResolvedValue({ data: [], error: null })

    const r = await eliminarImagen('img-ajena', 'prop-1')

    expect(r.error).toBeTruthy()
    expect(borrarMock).not.toHaveBeenCalled()
  })

  it('si el DELETE de la base falla, responde el mensaje generico y no toca Storage', async () => {
    resultadoBorradoMock.mockResolvedValue({ data: null, error: { code: '42501' } })

    const r = await eliminarImagen('img-1', 'prop-1')

    expect(r.error).toBeTruthy()
    expect(borrarMock).not.toHaveBeenCalled()
  })

  // La que mas importa a nivel de contrato con el almacen: se borra el archivo
  // REAL (se llama a borrar con la ruta que devolvio el DELETE), no solo la
  // fila. Que el objeto desaparece de R2 de verdad no se prueba aqui.
  it('borra la fila, pide el borrado del archivo en el almacen y revalida la ruta', async () => {
    const r = await eliminarImagen('img-1', 'prop-1')

    expect(r).toEqual({})
    expect(borrarMock).toHaveBeenCalledWith(['vendedor-1/prop-1/a.webp'])
    expect(revalidatePath).toHaveBeenCalledWith('/panel/propiedades/prop-1')
  })
})

describe('reordenarImagen', () => {
  beforeEach(() => {
    resultadoOrdenMock.mockReset().mockResolvedValue({
      data: [
        { id: 'img-a', orden: 0 },
        { id: 'img-b', orden: 1 },
        { id: 'img-c', orden: 2 },
      ],
    })
    rpcMock.mockReset().mockResolvedValue({ error: null })
    crearClienteServidor.mockReset().mockResolvedValue(clienteFalso())
    revalidatePath.mockReset()
  })

  it('mover la del medio "arriba" intercambia con la anterior via el RPC atomico', async () => {
    const r = await reordenarImagen('img-b', 'prop-1', 'arriba')

    expect(r).toEqual({})
    expect(rpcMock).toHaveBeenCalledWith('intercambiar_orden_imagenes', {
      p_imagen_id_1: 'img-b',
      p_imagen_id_2: 'img-a',
    })
    expect(revalidatePath).toHaveBeenCalledWith('/panel/propiedades/prop-1')
  })

  it('mover la del medio "abajo" intercambia con la siguiente', async () => {
    await reordenarImagen('img-b', 'prop-1', 'abajo')

    expect(rpcMock).toHaveBeenCalledWith('intercambiar_orden_imagenes', {
      p_imagen_id_1: 'img-b',
      p_imagen_id_2: 'img-c',
    })
  })

  it('la primera no puede moverse "arriba": no llama al RPC', async () => {
    const r = await reordenarImagen('img-a', 'prop-1', 'arriba')

    expect(r).toEqual({})
    expect(rpcMock).not.toHaveBeenCalled()
  })

  it('la ultima no puede moverse "abajo": no llama al RPC', async () => {
    const r = await reordenarImagen('img-c', 'prop-1', 'abajo')

    expect(r).toEqual({})
    expect(rpcMock).not.toHaveBeenCalled()
  })

  it('un id que no esta en el listado (no es tuyo) no llama al RPC', async () => {
    const r = await reordenarImagen('img-ajena', 'prop-1', 'arriba')

    expect(r).toEqual({})
    expect(rpcMock).not.toHaveBeenCalled()
  })

  // RIESGO 1: si el RPC atomico devuelve error (por ejemplo, RLS lo bloqueo
  // a mitad, o hubo un fallo real), se responde el mensaje generico y NO se
  // revalida -- al ser una unica funcion transaccional, o se movieron las
  // dos filas o no se movio ninguna; no hay estado a medias que mostrar.
  it('si el RPC falla, responde el mensaje generico y no revalida', async () => {
    rpcMock.mockResolvedValue({ error: { code: '42501' } })

    const r = await reordenarImagen('img-b', 'prop-1', 'arriba')

    expect(r.error).toBeTruthy()
    expect(revalidatePath).not.toHaveBeenCalled()
  })

  it('si el listado no llega (error de red/RLS antes de tiempo), responde el mensaje generico', async () => {
    resultadoOrdenMock.mockResolvedValue({ data: null })

    const r = await reordenarImagen('img-b', 'prop-1', 'arriba')

    expect(r.error).toBeTruthy()
    expect(rpcMock).not.toHaveBeenCalled()
  })
})
