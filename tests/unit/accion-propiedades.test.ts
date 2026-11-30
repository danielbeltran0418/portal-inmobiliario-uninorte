import { describe, it, expect, vi, beforeEach } from 'vitest'
import { faltantesParaPublicar } from '@/lib/propiedades/completitud'
import { MENSAJE_UBICACION_NO_GUARDADA } from '@/lib/errores/mapear'

const getUser = vi.fn()
const insertMock = vi.fn()
const singleMock = vi.fn()
const updateMock = vi.fn()
const eqMock = vi.fn()
const selectUpdateMock = vi.fn()
const upsertMock = vi.fn()
const eqSelectMock = vi.fn()
const maybeSingleMock = vi.fn()
const deleteMock = vi.fn()
const eqDeleteMock = vi.fn()
const selectDeleteMock = vi.fn()
const crearClienteServidor = vi.fn()
const crearClienteAdmin = vi.fn()
const redirect = vi.fn()
const revalidatePath = vi.fn()
const borrarMock = vi.fn()

// Igual que en tests/unit/limite-intentos.test.ts: cliente-admin.ts importa
// 'server-only', que revienta con "This module cannot be imported from a
// Client Component module" en cuanto se carga bajo Node/Vitest (no hay
// condicion "react-server" fuera de Next). Sin este mock, importar acciones.ts
// mas abajo -- que ahora importa crearClienteAdmin para drenarLimpieza --
// tira abajo TODA la suite, no solo las pruebas nuevas.
vi.mock('@/lib/supabase/cliente-servidor', () => ({ crearClienteServidor }))
vi.mock('@/lib/supabase/cliente-admin', () => ({ crearClienteAdmin }))
// Las fotos estan en R2 (no en Supabase Storage). Se sustituye el almacen entero:
// de paso evita cargar el SDK de S3 y 'server-only'. Solo interesa el borrado
// que hace drenarLimpieza.
vi.mock('@/lib/almacenamiento', () => ({
  obtenerAlmacen: () => ({ borrar: (...rutas: unknown[]) => borrarMock(...rutas) }),
}))
// El reindexado va por RabbitMQ (src/lib/rag/solicitar.ts): aqui solo interesa
// que la accion lo pida tras un cambio guardado.
const solicitarIndexado = vi.fn(async () => undefined)
vi.mock('@/lib/rag/solicitar', () => ({ solicitarIndexado }))
vi.mock('next/navigation', () => ({ redirect }))
vi.mock('next/cache', () => ({ revalidatePath }))

const { crearBorrador, actualizarPropiedad, cambiarEstado, eliminarPropiedad } = await import(
  '@/app/(vendedor)/panel/propiedades/acciones'
)

function clienteFalso() {
  return {
    auth: { getUser },
    from: () => ({
      insert: (payload: unknown) => {
        insertMock(payload)
        return { select: () => ({ single: singleMock }) }
      },
      update: (payload: unknown) => {
        updateMock(payload)
        return {
          eq: (columna: string, valor: string) => {
            eqMock(columna, valor)
            return { select: selectUpdateMock }
          },
        }
      },
      // Cadena de actualizarPropiedad() sobre propiedades_ubicacion:
      // .from('propiedades_ubicacion').upsert({...}, { onConflict: ... })
      // Se resuelve directo, sin encadenado -- igual que el codigo real, que
      // no le pide .select() a este upsert.
      upsert: (payload: unknown, opciones?: unknown) => upsertMock(payload, opciones),
      // Cadena de faltaParaPublicar() en cambiarEstado():
      // .select('precio, imagenes_propiedad(id)').eq('id', id).maybeSingle()
      select: (columnas: string) => ({
        eq: (columna: string, valor: string) => {
          eqSelectMock(columnas, columna, valor)
          return { maybeSingle: maybeSingleMock }
        },
      }),
      // Cadena de eliminarPropiedad(): .delete().eq('id', id).select('id')
      delete: () => {
        deleteMock()
        return {
          eq: (columna: string, valor: string) => {
            eqDeleteMock(columna, valor)
            return { select: selectDeleteMock }
          },
        }
      },
    }),
  }
}

// admin.from('limpieza_almacenamiento').select('id, ruta').limit(100)
// obtenerAlmacen().borrar([...rutas])   -> rutas confirmadas por R2
// admin.from('limpieza_almacenamiento').delete().in('id', [...])
const limiteMock = vi.fn()
const inMock = vi.fn()

function clienteAdminFalso() {
  return {
    from: () => ({
      select: () => ({ limit: limiteMock }),
      delete: () => ({ in: inMock }),
    }),
  }
}

function formulario(campos: Record<string, string>): FormData {
  const fd = new FormData()
  for (const [k, v] of Object.entries(campos)) fd.append(k, v)
  return fd
}

// En produccion redirect() interrumpe la ejecucion lanzando NEXT_REDIRECT. El
// mock reproduce ese lanzamiento: crearBorrador llama a redirect('/login') a
// MITAD de la funcion (no al final), asi que un mock que no lanzara dejaria
// caer en el bucle de insercion con `usuario.user` nulo y reventaria con un
// TypeError distinto al que se quiere comprobar.
function comoNextRedirect() {
  redirect.mockImplementation((ruta: string) => {
    throw new Error(`NEXT_REDIRECT:${ruta}`)
  })
}

describe('crearBorrador', () => {
  beforeEach(() => {
    getUser.mockReset().mockResolvedValue({ data: { user: { id: 'vendedor-1' } } })
    insertMock.mockReset()
    singleMock.mockReset().mockResolvedValue({ data: { id: 'prop-1' }, error: null })
    crearClienteServidor.mockReset().mockResolvedValue(clienteFalso())
    redirect.mockReset()
    revalidatePath.mockReset()
    comoNextRedirect()
  })

  it('con un titulo demasiado corto devuelve el error de campo y no llama a la base', async () => {
    const r = await crearBorrador({}, formulario({ titulo: 'Corto' }))

    expect(r.errores?.titulo).toBeTruthy()
    // Caso positivo del "no llama a la base": se comprueba que ni siquiera se
    // crea el cliente de Supabase, no solo que no se inserto.
    expect(crearClienteServidor).not.toHaveBeenCalled()
    expect(insertMock).not.toHaveBeenCalled()
  })

  it('sin usuario autenticado redirige a /login sin insertar', async () => {
    getUser.mockResolvedValue({ data: { user: null } })

    await expect(
      crearBorrador({}, formulario({ titulo: 'Apartamento en el norte de la ciudad' })),
    ).rejects.toThrow('NEXT_REDIRECT:/login')

    expect(insertMock).not.toHaveBeenCalled()
  })

  it('reintenta con otro slug si hay colision de unicidad (23505) y termina creando el borrador', async () => {
    singleMock
      .mockResolvedValueOnce({ data: null, error: { code: '23505' } })
      .mockResolvedValueOnce({ data: { id: 'prop-2' }, error: null })

    await expect(
      crearBorrador({}, formulario({ titulo: 'Apartamento en el norte de la ciudad' })),
    ).rejects.toThrow('NEXT_REDIRECT:/panel/propiedades/prop-2')

    expect(insertMock).toHaveBeenCalledTimes(2)
    const slugUno = (insertMock.mock.calls[0]![0] as { slug: string }).slug
    const slugDos = (insertMock.mock.calls[1]![0] as { slug: string }).slug
    expect(slugUno).not.toBe(slugDos)
  })

  // Hallazgo Medio de revision: el bucle es correcto por inspeccion (sale al
  // acertar, no reintenta ante un error que no sea 23505, y si se agotan los
  // 3 intentos `id` queda null), pero el camino de agotamiento nunca se
  // habia ejercitado. Tres colisiones seguidas deben devolver error, no
  // colarse con un id nulo hacia revalidatePath/redirect.
  it('si las 3 colisiones de slug se agotan, devuelve error y no continua con id nulo', async () => {
    singleMock.mockResolvedValue({ data: null, error: { code: '23505' } })

    const r = await crearBorrador(
      {},
      formulario({ titulo: 'Apartamento en el norte de la ciudad' }),
    )

    // INTENTOS_DE_SLUG en acciones.ts vale 3; no se exporta, se fija aqui.
    expect(insertMock).toHaveBeenCalledTimes(3)
    expect(r.error).toBeTruthy()
    expect(redirect).not.toHaveBeenCalled()
    expect(revalidatePath).not.toHaveBeenCalled()
  })

  // Hallazgo Medio de revision: precio: 1 como marcador era indistinguible
  // de un precio real para faltantesParaPublicar (ambos son positivos). La
  // migracion 20260907000100 quito el NOT NULL de precio para que el
  // borrador pueda nacer sin el, y crearBorrador dejo de mandarlo. Esta
  // prueba conecta las dos puntas: si alguien reintroduce un marcador
  // numerico aqui, faltantesParaPublicar deja de reportar "El precio" y la
  // prueba cae.
  it('el borrador nuevo no manda un precio de marcador: sigue apareciendo como pendiente', async () => {
    await expect(
      crearBorrador({}, formulario({ titulo: 'Apartamento en el norte de la ciudad' })),
    ).rejects.toThrow('NEXT_REDIRECT:/panel/propiedades/prop-1')

    const payload = insertMock.mock.calls[0]![0] as Record<string, unknown>

    const faltan = faltantesParaPublicar({
      descripcion: (payload.descripcion as string | undefined) ?? '',
      barrio_id: (payload.barrio_id as string | null | undefined) ?? null,
      precio: (payload.precio as number | null | undefined) ?? null,
      numeroDeImagenes: 0,
    })
    expect(faltan).toContain('El precio')
  })

  it('ante un error que no es de colision de slug, no reintenta y responde el mensaje generico', async () => {
    singleMock.mockResolvedValue({ data: null, error: { code: '42501' } })

    const r = await crearBorrador({}, formulario({ titulo: 'Apartamento en el norte de la ciudad' }))

    expect(insertMock).toHaveBeenCalledTimes(1)
    expect(r.error).toBeTruthy()
    expect(redirect).not.toHaveBeenCalled()
  })

  it('crea el borrador, revalida /panel y redirige a la propiedad recien creada', async () => {
    await expect(
      crearBorrador({}, formulario({ titulo: 'Apartamento en el norte de la ciudad' })),
    ).rejects.toThrow('NEXT_REDIRECT:/panel/propiedades/prop-1')

    expect(revalidatePath).toHaveBeenCalledWith('/panel')
  })
})

const datosValidos = {
  id: 'prop-1',
  titulo: 'Apartamento remodelado en el norte',
  descripcion: 'Descripcion completa del inmueble.',
  operacion: 'venta',
  tipo_inmueble: 'apartamento',
  precio: '250000000',
}

describe('actualizarPropiedad', () => {
  beforeEach(() => {
    updateMock.mockReset()
    eqMock.mockReset()
    selectUpdateMock.mockReset().mockResolvedValue({ data: [{ id: 'prop-1' }], error: null })
    upsertMock.mockReset().mockResolvedValue({ data: null, error: null })
    crearClienteServidor.mockReset().mockResolvedValue(clienteFalso())
    revalidatePath.mockReset()
  })

  it('sin id devuelve el error generico y no llama a la base', async () => {
    const r = await actualizarPropiedad({}, formulario({ titulo: datosValidos.titulo }))

    expect(r.error).toBeTruthy()
    expect(crearClienteServidor).not.toHaveBeenCalled()
    expect(updateMock).not.toHaveBeenCalled()
  })

  it('con datos invalidos devuelve errores con la clave del campo correcto', async () => {
    const r = await actualizarPropiedad({}, formulario({ ...datosValidos, precio: '-100' }))

    expect(r.errores?.precio).toBeTruthy()
    // Caso positivo de la clave correcta: un campo valido no debe aparecer.
    expect(r.errores?.titulo).toBeUndefined()
    expect(updateMock).not.toHaveBeenCalled()
  })

  // La prueba que mas importa: el slug se genera UNA vez al crear la
  // propiedad y no cambia jamas. Si alguien anade `slug` al objeto que se
  // manda al UPDATE (a mano, o por spread de formData), esta prueba falla.
  it('el UPDATE nunca incluye la columna slug, aunque el formulario la traiga', async () => {
    const fd = formulario(datosValidos)
    fd.append('slug', 'un-slug-distinto-forzado-por-el-cliente')

    const r = await actualizarPropiedad({}, fd)

    expect(r).toEqual({})
    expect(updateMock).toHaveBeenCalledTimes(1)
    const payload = updateMock.mock.calls[0]![0] as Record<string, unknown>
    expect(payload).not.toHaveProperty('slug')
    // Y no porque el update fallara antes de llegar: si de verdad se aplico,
    // los campos reales si estan.
    expect(payload.titulo).toBe(datosValidos.titulo)
  })

  it('si RLS filtra todas las filas (no es el dueno) responde el error generico', async () => {
    selectUpdateMock.mockResolvedValue({ data: [], error: null })

    const r = await actualizarPropiedad({}, formulario(datosValidos))

    expect(r.error).toBeTruthy()
  })

  // Correccion del hallazgo Importante "un borrador no se puede guardar sin
  // precio": antes de esta correccion, esquemaPropiedad exigia precio
  // positivo y esta llamada devolvia { errores: { precio } } SIN llegar a
  // invocar el UPDATE -- perdiendo tambien titulo/descripcion/operacion,
  // aunque fueran validos por su cuenta. Un borrador recien creado
  // (crearBorrador, Task 8) nace con precio NULL a proposito.
  // Hallazgo Importante de la revision final: esquemaPropiedad normaliza
  // vacio a `undefined` en la VALIDACION (correcto, sigue significando "sin
  // dato"), pero pasar esa clave `undefined` tal cual a `.update()` equivale
  // a NO enviarla -- JSON.stringify la omite del cuerpo real de la peticion
  // -- y PostgREST deja la columna intacta en vez de vaciarla. paraElUpdate()
  // debe convertir cada uno de los SEIS opcionales vaciados en `null`
  // explicito antes de llegar al UPDATE.
  it('[campos colombianos] estrato, administracion, parqueaderos, año y piso llegan al UPDATE', async () => {
    const r = await actualizarPropiedad({}, formulario({
      ...datosValidos, estrato: '4', administracion: '350000', parqueaderos: '2', anio_construccion: '2015', piso: '8',
    }))
    expect(r).toEqual({})
    expect(updateMock.mock.calls[0]![0]).toMatchObject({
      estrato: 4, administracion: 350000, parqueaderos: 2, anio_construccion: 2015, piso: 8,
    })
  })

  it('[campos colombianos] vaciados se escriben como null y un estrato 7 se rechaza', async () => {
    await actualizarPropiedad({}, formulario({
      ...datosValidos, estrato: '', administracion: '', parqueaderos: '', anio_construccion: '', piso: '',
    }))
    expect(updateMock.mock.calls[0]![0]).toMatchObject({
      estrato: null, administracion: null, parqueaderos: null, anio_construccion: null, piso: null,
    })
    updateMock.mockClear()
    const r = await actualizarPropiedad({}, formulario({ ...datosValidos, estrato: '7' }))
    expect(r.errores?.estrato).toBeTruthy()
    expect(updateMock).not.toHaveBeenCalled()
  })

  it('cada campo opcional vaciado llega al UPDATE como null explicito, no ausente', async () => {
    const r = await actualizarPropiedad({}, formulario({
      ...datosValidos,
      precio: '',
      habitaciones: '',
      banos: '',
      area_m2: '',
      barrio_id: '',
      direccion: '',
    }))

    expect(r).toEqual({})
    const payload = updateMock.mock.calls[0]![0] as Record<string, unknown>
    expect(payload.precio).toBeNull()
    expect(payload.habitaciones).toBeNull()
    expect(payload.banos).toBeNull()
    expect(payload.area_m2).toBeNull()
    expect(payload.barrio_id).toBeNull()
    // direccion ya NO viaja en el UPDATE de `propiedades`: se separo en
    // acciones.ts (`const { direccion, ...datosPropiedad } = analisis.data`)
    // y se escribe aparte en propiedades_ubicacion. Que payload NO la tenga
    // es la prueba de que paraElUpdate() de verdad recibe el tipo sin ella.
    expect(payload).not.toHaveProperty('direccion')
    // Y las cinco claves que quedan estan de verdad PRESENTES en el objeto --
    // lo que JSON.stringify preservaria -- no solo `undefined` en un objeto
    // que las omitiria al serializar.
    for (const campo of ['precio', 'habitaciones', 'banos', 'area_m2', 'barrio_id']) {
      expect(Object.prototype.hasOwnProperty.call(payload, campo)).toBe(true)
    }

    // El mismo vaciado-a-null explicito se replica para propiedades_ubicacion:
    // el upsert recibe `direccion: null`, no una clave ausente.
    expect(upsertMock).toHaveBeenCalledTimes(1)
    const payloadUbicacion = upsertMock.mock.calls[0]![0] as Record<string, unknown>
    const opcionesUbicacion = upsertMock.mock.calls[0]![1] as Record<string, unknown>
    expect(payloadUbicacion).toEqual({ propiedad_id: datosValidos.id, direccion: null, latitud: null, longitud: null })
    expect(opcionesUbicacion).toEqual({ onConflict: 'propiedad_id' })
  })

  it('el upsert de propiedades_ubicacion recibe la direccion real cuando si viene informada', async () => {
    const r = await actualizarPropiedad({}, formulario({
      ...datosValidos,
      direccion: 'Calle 72 # 45-10',
    }))

    expect(r).toEqual({})
    const payload = updateMock.mock.calls[0]![0] as Record<string, unknown>
    expect(payload).not.toHaveProperty('direccion')

    expect(upsertMock).toHaveBeenCalledTimes(1)
    const payloadUbicacion = upsertMock.mock.calls[0]![0] as Record<string, unknown>
    expect(payloadUbicacion).toEqual({ propiedad_id: datosValidos.id, direccion: 'Calle 72 # 45-10', latitud: null, longitud: null })
  })

  it('[mapa] las coordenadas pegadas se guardan como latitud y longitud en la tabla privada', async () => {
    const r = await actualizarPropiedad({}, formulario({ ...datosValidos, coordenadas: '10.9878, -74.7889' }))
    expect(r).toEqual({})
    const payload = updateMock.mock.calls[0]![0] as Record<string, unknown>
    expect(payload).not.toHaveProperty('coordenadas')
    expect(payload).not.toHaveProperty('latitud')
    const payloadUbicacion = upsertMock.mock.calls[0]![0] as Record<string, unknown>
    expect(payloadUbicacion).toMatchObject({ latitud: 10.9878, longitud: -74.7889 })
  })

  it('[mapa] unas coordenadas fuera de Colombia o mal pegadas se rechazan sin guardar', async () => {
    const r = await actualizarPropiedad({}, formulario({ ...datosValidos, coordenadas: '40.41, -3.70' }))
    expect(r.errores?.coordenadas).toMatch(/Colombia/)
    expect(updateMock).not.toHaveBeenCalled()
  })

  // Hallazgo Importante de la revision final de rama: cuando el UPDATE de
  // propiedades tiene exito pero el upsert de propiedades_ubicacion falla, el
  // vendedor debe enterarse de la VERDAD -- se guardaron los demas campos,
  // no la direccion -- y la cache de Next debe quedar consistente con lo que
  // de verdad cambio en la base (el UPDATE si se aplico). Antes de este
  // arreglo se devolvia MENSAJE_GENERICO y se salia ANTES de revalidatePath,
  // como si nada se hubiera guardado.
  it('si el upsert de propiedades_ubicacion falla, guarda lo demas, avisa con el mensaje honesto y revalida igual', async () => {
    upsertMock.mockResolvedValueOnce({ data: null, error: { code: '23505', message: 'boom' } })

    const r = await actualizarPropiedad({}, formulario(datosValidos))

    // (a) el mensaje es el especifico de fallo parcial, no el generico.
    expect(r.error).toBe(MENSAJE_UBICACION_NO_GUARDADA)
    // (b) el UPDATE de propiedades SI se llamo (y con exito, via selectUpdateMock
    // configurado en el beforeEach): los demas campos quedaron guardados.
    expect(updateMock).toHaveBeenCalledTimes(1)
    // (c) revalidatePath se llamo con las MISMAS rutas del camino de exito:
    // la cache de Next no debe quedar desincronizada de lo que si se guardo.
    expect(revalidatePath).toHaveBeenCalledWith(`/panel/propiedades/${datosValidos.id}`)
    expect(revalidatePath).toHaveBeenCalledWith('/panel')
  })

  it('si RLS filtra el UPDATE de propiedades (no es el dueno), ni siquiera intenta el upsert de ubicacion', async () => {
    selectUpdateMock.mockResolvedValue({ data: [], error: null })

    const r = await actualizarPropiedad({}, formulario(datosValidos))

    expect(r.error).toBeTruthy()
    expect(upsertMock).not.toHaveBeenCalled()
  })

  it('guarda un borrador sin precio: no es error de campo, y SI llega a llamar al UPDATE', async () => {
    const r = await actualizarPropiedad({}, formulario({ ...datosValidos, precio: '' }))

    expect(r).toEqual({})
    expect(r.errores?.precio).toBeUndefined()
    expect(updateMock).toHaveBeenCalledTimes(1)
    const payload = updateMock.mock.calls[0]![0] as Record<string, unknown>
    expect(payload.titulo).toBe(datosValidos.titulo)
  })

  it('actualiza correctamente y revalida las rutas del panel y de la propiedad', async () => {
    const r = await actualizarPropiedad({}, formulario(datosValidos))

    expect(r).toEqual({})
    expect(revalidatePath).toHaveBeenCalledWith('/panel/propiedades/prop-1')
    expect(revalidatePath).toHaveBeenCalledWith('/panel')
  })
})

describe('cambiarEstado', () => {
  beforeEach(() => {
    eqSelectMock.mockReset()
    maybeSingleMock.mockReset()
    updateMock.mockReset()
    eqMock.mockReset()
    selectUpdateMock.mockReset().mockResolvedValue({ data: [{ id: 'prop-1' }], error: null })
    crearClienteServidor.mockReset().mockResolvedValue(clienteFalso())
    revalidatePath.mockReset()
    solicitarIndexado.mockClear()
  })

  // El defecto que corrigio esta tarea: el brief original mandaba mapear
  // 23514 -> "necesitas una foto" a ciegas, pero hay DOS triggers que lanzan
  // ese mismo codigo (propiedades_exigir_imagen y propiedades_exigir_precio,
  // ver mapear.ts). faltaParaPublicar() evita la ambiguedad consultando la
  // fila real ANTES del UPDATE, asi que ninguna de estas dos pruebas depende
  // en absoluto del codigo de error de Postgres.
  it('al publicar sin fotos, devuelve el mensaje de foto y no llega a hacer el UPDATE', async () => {
    maybeSingleMock.mockResolvedValue({ data: { precio: 300000, imagenes_propiedad: [] } })

    const r = await cambiarEstado('prop-1', 'publicada')

    expect(r.error).toBe('Para publicar necesitas subir al menos una foto de la propiedad.')
    expect(updateMock).not.toHaveBeenCalled()
    expect(solicitarIndexado).not.toHaveBeenCalled()
  })

  it('al publicar con fotos pero sin precio, devuelve el mensaje de precio y no llega a hacer el UPDATE', async () => {
    maybeSingleMock.mockResolvedValue({
      data: { precio: null, imagenes_propiedad: [{ id: 'img-1' }] },
    })

    const r = await cambiarEstado('prop-1', 'publicada')

    expect(r.error).toBe('Para publicar necesitas fijar un precio para la propiedad.')
    expect(updateMock).not.toHaveBeenCalled()
  })

  // Decision documentada: si faltan las dos cosas se avisa de la foto
  // primero, igual que en la base (los triggers BEFORE se ejecutan en orden
  // alfabetico de nombre: 'imagen' antes que 'precio').
  it('si faltan foto y precio a la vez, se muestra el mensaje de la foto', async () => {
    maybeSingleMock.mockResolvedValue({ data: { precio: null, imagenes_propiedad: [] } })

    const r = await cambiarEstado('prop-1', 'publicada')

    expect(r.error).toBe('Para publicar necesitas subir al menos una foto de la propiedad.')
  })

  it('con foto y precio, publicar SI actualiza el estado y revalida las rutas', async () => {
    maybeSingleMock.mockResolvedValue({
      data: { precio: 300000, imagenes_propiedad: [{ id: 'img-1' }] },
    })

    const r = await cambiarEstado('prop-1', 'publicada')

    expect(r).toEqual({})
    expect(updateMock).toHaveBeenCalledWith({ estado: 'publicada' })
    expect(revalidatePath).toHaveBeenCalledWith('/panel')
    expect(revalidatePath).toHaveBeenCalledWith('/panel/propiedades/prop-1')
    // Publicada: se pide al worker que la meta al indice semantico.
    expect(solicitarIndexado).toHaveBeenCalledWith('prop-1')
  })

  // Pausar, marcar vendida o devolver a borrador no tienen requisito alguno
  // en la base: la comprobacion previa es SOLO para 'publicada'.
  it('cambiar a un estado que no es publicada no consulta faltaParaPublicar', async () => {
    const r = await cambiarEstado('prop-1', 'pausada')

    expect(r).toEqual({})
    expect(maybeSingleMock).not.toHaveBeenCalled()
    expect(updateMock).toHaveBeenCalledWith({ estado: 'pausada' })
    // Pausada: el worker la saca del indice.
    expect(solicitarIndexado).toHaveBeenCalledWith('prop-1')
  })

  it('si RLS filtra todas las filas (no es el dueno) responde el error generico y no pide reindexar', async () => {
    selectUpdateMock.mockResolvedValue({ data: [], error: null })

    const r = await cambiarEstado('prop-1', 'pausada')

    expect(r.error).toBeTruthy()
    expect(solicitarIndexado).not.toHaveBeenCalled()
  })

  // Red de seguridad: si el UPDATE llega a fallar con 23514 pese a la
  // comprobacion previa (la carrera que documenta MENSAJE_REQUISITOS_PUBLICACION
  // en mapear.ts), cambiarEstado usa mapearError(error).mensaje, no el
  // mensaje generico a secas.
  it('si el UPDATE falla con 23514 pese a la comprobacion previa, usa el mensaje combinado de mapearError', async () => {
    maybeSingleMock.mockResolvedValue({
      data: { precio: 300000, imagenes_propiedad: [{ id: 'img-1' }] },
    })
    selectUpdateMock.mockResolvedValue({ data: null, error: { code: '23514' } })

    const r = await cambiarEstado('prop-1', 'publicada')

    expect(r.error).toBe('Para publicar, la propiedad necesita al menos una foto y un precio.')
  })
})

describe('eliminarPropiedad', () => {
  beforeEach(() => {
    deleteMock.mockReset()
    eqDeleteMock.mockReset()
    selectDeleteMock.mockReset().mockResolvedValue({ data: [{ id: 'prop-1' }], error: null })
    crearClienteServidor.mockReset().mockResolvedValue(clienteFalso())
    crearClienteAdmin.mockReset().mockReturnValue(clienteAdminFalso())
    limiteMock.mockReset().mockResolvedValue({ data: [] })
    borrarMock.mockReset().mockResolvedValue([])
    inMock.mockReset().mockResolvedValue({ data: null, error: null })
    revalidatePath.mockReset()
  })

  it('si RLS filtra todas las filas (no es el dueno) responde el error generico y no drena la cola', async () => {
    selectDeleteMock.mockResolvedValue({ data: [], error: null })

    const r = await eliminarPropiedad('prop-ajena')

    expect(r.error).toBeTruthy()
    expect(crearClienteAdmin).not.toHaveBeenCalled()
  })

  it('si el DELETE de la base falla, responde el error generico y no drena la cola', async () => {
    selectDeleteMock.mockResolvedValue({ data: null, error: { code: '42501' } })

    const r = await eliminarPropiedad('prop-1')

    expect(r.error).toBeTruthy()
    expect(crearClienteAdmin).not.toHaveBeenCalled()
  })

  it('borra la propiedad, no hay nada pendiente en la cola: no llama al almacen', async () => {
    const r = await eliminarPropiedad('prop-1')

    expect(r).toEqual({})
    expect(deleteMock).toHaveBeenCalled()
    expect(eqDeleteMock).toHaveBeenCalledWith('id', 'prop-1')
    expect(limiteMock).toHaveBeenCalled()
    expect(borrarMock).not.toHaveBeenCalled()
    expect(revalidatePath).toHaveBeenCalledWith('/panel')
  })

  it('drena la cola: pide el borrado de todas las rutas y quita de la cola solo las que borrar() devolvio', async () => {
    limiteMock.mockResolvedValue({
      data: [
        { id: 1, ruta: 'vendedor-1/a.webp' },
        { id: 2, ruta: 'vendedor-1/b.webp' },
      ],
    })
    // R2 confirma solo la primera: la fila 2 debe quedarse en la cola, no
    // perderse en silencio.
    borrarMock.mockResolvedValue(['vendedor-1/a.webp'])

    const r = await eliminarPropiedad('prop-1')

    expect(r).toEqual({})
    expect(borrarMock).toHaveBeenCalledWith(['vendedor-1/a.webp', 'vendedor-1/b.webp'])
    expect(inMock).toHaveBeenCalledTimes(1)
    expect(inMock).toHaveBeenCalledWith('id', [1])
  })

  it('si el almacen no confirma ninguna ruta, no borra nada de limpieza_almacenamiento', async () => {
    limiteMock.mockResolvedValue({ data: [{ id: 1, ruta: 'vendedor-1/a.webp' }] })
    borrarMock.mockResolvedValue([])

    const r = await eliminarPropiedad('prop-1')

    expect(r).toEqual({})
    expect(borrarMock).toHaveBeenCalledWith(['vendedor-1/a.webp'])
    expect(inMock).not.toHaveBeenCalled()
  })
})
