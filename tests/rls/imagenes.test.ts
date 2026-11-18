import { describe, it, expect, beforeAll } from 'vitest'
import { clienteAnonimo, clienteAdmin, clienteComo, crearUsuarioDePrueba } from './ayudantes'

const A = { correo: 'img-vendedor-a@prueba.test', password: 'ClaveDePrueba123!' }
const B = { correo: 'img-vendedor-b@prueba.test', password: 'ClaveDePrueba123!' }
const MODERADOR = { correo: 'img-super-admin@prueba.test', password: 'ClaveDePrueba123!' }
let idPublicada = ''
let idBorrador = ''
let idVendedorB = ''

describe('imagenes de propiedad', () => {
  beforeAll(async () => {
    const idA = await crearUsuarioDePrueba({ ...A, rol: 'vendedor' })
    idVendedorB = await crearUsuarioDePrueba({ ...B, rol: 'vendedor' })
    const admin = clienteAdmin()
    const { data: barrio } = await admin.from('barrios').select('id').eq('slug', 'riomar').single()
    const base = {
      vendedor_id: idA, barrio_id: barrio!.id, operacion: 'arriendo',
      tipo_inmueble: 'casa', precio: 2500000, descripcion: 'x',
    }
    // Nace en borrador y se publica con una imagen PRESTADA que se borra
    // enseguida: desde 20260904000300_exigir_imagen_publicar.sql, un INSERT
    // directo con estado 'publicada' sin imagenes lo rechaza el trigger con
    // 23514 -- pero las pruebas de abajo pinan el conteo exacto de imagenes
    // de idPublicada ("Control positivo: pin exacto del conteo"), asi que no
    // puede quedar con una imagen de fixture puesta aqui. El trigger solo se
    // evalua al insertar/actualizar la fila de propiedades, no al borrar una
    // imagen despues: una vez publicada, borrar la imagen prestada no la
    // vuelve a poner en borrador.
    const { data: p } = await admin.from('propiedades')
      .insert({ ...base, slug: 'casa-riomar-imagenes', titulo: 'Casa con imagenes' })
      .select('id').single()
    idPublicada = p!.id
    const { data: imagenPrestada, error: errorPrestada } = await admin.from('imagenes_propiedad')
      .insert({ propiedad_id: idPublicada, ruta_storage: 'fixtures/prestada.webp', alt_text: 'Imagen prestada para publicar' })
      .select('id').single()
    if (errorPrestada) throw errorPrestada
    const { error: errorPublicar } = await admin.from('propiedades')
      .update({ estado: 'publicada' }).eq('id', idPublicada)
    if (errorPublicar) throw errorPublicar
    await admin.from('imagenes_propiedad').delete().eq('id', imagenPrestada!.id)
    const { data: b } = await admin.from('propiedades')
      .insert({ ...base, slug: 'casa-riomar-borrador', titulo: 'Casa en borrador', estado: 'borrador' })
      .select('id').single()
    idBorrador = b!.id
  })

  it('rechaza una imagen sin alt_text', async () => {
    const { error } = await clienteAdmin().from('imagenes_propiedad')
      .insert({ propiedad_id: idPublicada, ruta_storage: 'x/1.webp', orden: 1 })
    // alt_text ausente -> la columna recibe NULL -> viola NOT NULL antes de
    // llegar al CHECK (un CHECK con NULL se evalua como "no violado").
    expect(error?.code).toBe('23502')
  })

  it('rechaza una imagen con alt_text demasiado corto', async () => {
    const { error } = await clienteAdmin().from('imagenes_propiedad')
      .insert({ propiedad_id: idPublicada, ruta_storage: 'x/1b.webp', alt_text: 'hi', orden: 1 })
    // alt_text presente pero de 2 caracteres -> NOT NULL se cumple, pero
    // el CHECK length(TRIM(alt_text)) >= 5 falla.
    expect(error?.code).toBe('23514')
  })

  it('acepta una imagen con alt_text', async () => {
    const { error } = await clienteAdmin().from('imagenes_propiedad')
      .insert({ propiedad_id: idPublicada, ruta_storage: 'x/2.webp', alt_text: 'Fachada de la casa en Riomar', orden: 1 })
    expect(error).toBeNull()
  })

  it('el anonimo ve las imagenes de una propiedad publicada', async () => {
    // Control positivo: pin exacto del conteo (solo la imagen aceptada arriba
    // debe existir para esta propiedad en este punto de la suite).
    const { data } = await clienteAnonimo().from('imagenes_propiedad').select('id').eq('propiedad_id', idPublicada)
    expect(data).toHaveLength(1)
  })

  it('el anonimo NO ve las imagenes de un borrador', async () => {
    await clienteAdmin().from('imagenes_propiedad')
      .insert({ propiedad_id: idBorrador, ruta_storage: 'x/3.webp', alt_text: 'Interior', orden: 1 })
    const { data } = await clienteAnonimo().from('imagenes_propiedad').select('id').eq('propiedad_id', idBorrador)
    expect(data).toHaveLength(0)
  })

  it('el vendedor B no puede anadir imagenes a la propiedad del vendedor A', async () => {
    const cliente = await clienteComo(B.correo, B.password)
    const { error } = await cliente.from('imagenes_propiedad')
      .insert({ propiedad_id: idPublicada, ruta_storage: 'x/4.webp', alt_text: 'Intruso', orden: 9 })
    expect(error?.code).toBe('42501')
  })

  // Nadie probaba que un vendedor no pueda sacar una imagen suya HACIA FUERA:
  // las demas pruebas cubren al intruso escribiendo sobre lo ajeno, y ninguna
  // cambiaba propiedad_id.
  //
  // Ojo con lo que esta prueba demuestra y lo que no: la proteccion ya existia
  // antes de 20260831000200, porque PostgreSQL usa la expresion de USING como
  // WITH CHECK cuando esta no se declara. La migracion solo la hace explicita.
  // Lo que esta prueba fija es el comportamiento, no la forma de escribirlo:
  // falla si alguien afloja el WITH CHECK (verificado poniendolo en `true`) y
  // falla tambien si alguien lo endurece de mas, por el caso positivo del
  // final.
  it('el vendedor A no puede mover una imagen suya a una propiedad del vendedor B', async () => {
    const admin = clienteAdmin()
    const { data: barrio } = await admin.from('barrios').select('id').eq('slug', 'riomar').single()

    // estado 'publicada' A PROPOSITO, y esto es lo delicado de la prueba.
    //
    // PostgREST convierte el .select() encadenado en un RETURNING, y a las
    // filas devueltas por un RETURNING se les aplican las politicas de SELECT.
    // Con la propiedad de B en 'borrador', la fila resultante no seria visible
    // para A por ninguna politica de lectura, y Postgres devolveria 42501
    // igualmente -- por la lectura, no por el WITH CHECK. La prueba pasaria
    // aunque el WITH CHECK fuera `true`. Comprobado: con B en 'borrador' y
    // WITH CHECK (true), el movimiento se bloquea; con B 'publicada' y el
    // mismo WITH CHECK (true), el movimiento SE CONSUMA.
    //
    // Publicada, la fila resultante SI seria legible para A via
    // imagenes_lectura_publica, asi que lo unico que puede impedir el
    // movimiento es el WITH CHECK de la politica de UPDATE. Que es lo que se
    // quiere medir.
    // Igual que arriba: nace en borrador, se le presta una imagen para poder
    // publicarse (23514 sin ella desde 20260904000300), y esa imagen
    // prestada se borra para que el unico movimiento de imagenes sobre esta
    // propiedad, mas abajo, sea el que la prueba esta midiendo.
    const { data: propiedadB, error: errorPropiedadB } = await admin.from('propiedades').insert({
      vendedor_id: idVendedorB, barrio_id: barrio!.id, operacion: 'arriendo',
      tipo_inmueble: 'casa', precio: 1800000, descripcion: 'x',
      slug: 'casa-del-vendedor-b', titulo: 'Casa del vendedor B',
    }).select('id').single()
    expect(errorPropiedadB).toBeNull()
    const { data: imagenPrestadaB, error: errorImagenPrestadaB } = await admin.from('imagenes_propiedad')
      .insert({ propiedad_id: propiedadB!.id, ruta_storage: 'fixtures/prestada-b.webp', alt_text: 'Imagen prestada para publicar' })
      .select('id').single()
    expect(errorImagenPrestadaB).toBeNull()
    const { error: errorPublicarB } = await admin.from('propiedades')
      .update({ estado: 'publicada' }).eq('id', propiedadB!.id)
    expect(errorPublicarB).toBeNull()
    await admin.from('imagenes_propiedad').delete().eq('id', imagenPrestadaB!.id)

    const { data: imagen, error: errorImagen } = await admin.from('imagenes_propiedad').insert({
      propiedad_id: idPublicada, ruta_storage: 'x/secuestro.webp',
      alt_text: 'Imagen que se intenta mover', orden: 7,
    }).select('id').single()
    expect(errorImagen).toBeNull()

    const cliente = await clienteComo(A.correo, A.password)

    // Se encadena .select(): un UPDATE de PostgREST que no afecta filas
    // devuelve error nulo, asi que sin las filas devueltas la asercion no
    // distinguiria "denegado" de "no habia nada que actualizar".
    const { data: secuestro, error } = await cliente.from('imagenes_propiedad')
      .update({ propiedad_id: propiedadB!.id }).eq('id', imagen!.id)
      .select('id, propiedad_id')

    // Una violacion de WITH CHECK no filtra en silencio: levanta error.
    expect(error?.code).toBe('42501')
    expect(secuestro ?? []).toHaveLength(0)

    // Y el dato en la base sigue intacto, leido con service_role (salta RLS).
    const { data: enBase } = await admin.from('imagenes_propiedad')
      .select('propiedad_id').eq('id', imagen!.id).single()
    expect(enBase!.propiedad_id).toBe(idPublicada)

    // Caso positivo en el mismo test: el dueno SI puede editar su propia
    // imagen. Sin esto, un WITH CHECK o un GRANT que denegara todo UPDATE
    // pasaria las aserciones de arriba.
    const { data: editada, error: errorEditar } = await cliente.from('imagenes_propiedad')
      .update({ alt_text: 'Texto corregido por su dueno' }).eq('id', imagen!.id)
      .select('id, alt_text')
    expect(errorEditar).toBeNull()
    expect(editada).toHaveLength(1)

    // Mover una imagen a otra propiedad, ni siquiera propia, ya no esta
    // permitido (20261007000100): su ruta de Storage lleva el id de la
    // propiedad, y la aplicacion nunca la mueve. Solo alt_text y orden se
    // editan despues de crearla.
    const { error: errorMover } = await cliente.from('imagenes_propiedad')
      .update({ propiedad_id: idBorrador }).eq('id', imagen!.id)
    expect(errorMover?.code).toBe('42501')
  })

  /**
   * Hallazgo I7: imagenes_propiedad era la unica tabla del modelo sin politica
   * de super_admin, justo la que hace falta para moderar fotos.
   *
   * Las tres pruebas comparten la misma imagen sobre una propiedad del
   * vendedor A, y en cada una el vendedor B -- que no es dueno de nada de eso
   * -- hace de control negativo EN EL MISMO test. Sin el, una politica escrita
   * como `USING (true)` pasaria las aserciones del super_admin y habria abierto
   * las fotos de todo el portal a cualquier vendedor.
   */
  describe('moderacion del super_admin', () => {
    let idImagenAjena = ''

    beforeAll(async () => {
      await crearUsuarioDePrueba({ ...MODERADOR, rol: 'super_admin' })
    })

    // Imagen nueva por prueba: la de borrado desaparece, y encadenar las tres
    // sobre la misma fila las haria dependientes del orden de ejecucion.
    async function imagenSobrePropiedadDeA(etiqueta: string): Promise<string> {
      const { data, error } = await clienteAdmin().from('imagenes_propiedad').insert({
        propiedad_id: idPublicada,
        ruta_storage: `x/moderacion-${etiqueta}.webp`,
        alt_text: `Imagen a moderar ${etiqueta}`,
        orden: 20,
      }).select('id').single()
      expect(error).toBeNull()
      return data!.id
    }

    /**
     * Sobre un BORRADOR, y esto es lo delicado de la prueba.
     *
     * La primera version usaba la propiedad publicada y pasaba IGUAL sin la
     * migracion: sobre lo publicado, el super_admin ya veia la imagen por
     * imagenes_lectura_publica, como cualquiera. La prueba habria certificado
     * una politica que no existia. Verificado quitando la migracion: en verde.
     *
     * Sobre un borrador no hay lectura publica ni lectura de dueno que valgan
     * -- el moderador no es el vendedor A -- asi que lo unico que puede hacer
     * visible esa fila es imagenes_lectura_super_admin. Que es lo que se mide.
     */
    it('el super_admin VE la imagen de un BORRADOR ajeno; el vendedor B no', async () => {
      const { data: imagen, error: errorInsert } = await clienteAdmin()
        .from('imagenes_propiedad').insert({
          propiedad_id: idBorrador,
          ruta_storage: 'x/moderacion-borrador.webp',
          alt_text: 'Imagen de un borrador ajeno',
          orden: 21,
        }).select('id').single()
      expect(errorInsert).toBeNull()
      idImagenAjena = imagen!.id

      const moderador = await clienteComo(MODERADOR.correo, MODERADOR.password)
      const { data: comoAdmin, error } = await moderador
        .from('imagenes_propiedad').select('id, alt_text').eq('id', idImagenAjena)
      expect(error).toBeNull()
      expect(comoAdmin).toHaveLength(1)

      // Control negativo en el mismo test: el vendedor B es un authenticated
      // cualquiera y no ve nada de ese borrador. Sin esto, una politica
      // `USING (true)` pasaria la asercion de arriba y habria abierto los
      // borradores de todo el portal.
      const vendedorB = await clienteComo(B.correo, B.password)
      const { data: comoVendedor } = await vendedorB
        .from('imagenes_propiedad').select('id').eq('id', idImagenAjena)
      expect(comoVendedor ?? []).toHaveLength(0)
    })

    it('el super_admin BORRA la imagen de una propiedad ajena; el vendedor B no', async () => {
      const id = await imagenSobrePropiedadDeA('borrar')
      const admin = clienteAdmin()

      // Primero el control negativo, sobre la fila que todavia existe.
      //
      // Se encadena .select(): un DELETE de PostgREST que no afecta filas
      // devuelve error NULO -- RLS filtra las filas antes de borrarlas, no
      // levanta una excepcion. Sin las filas devueltas, "no paso nada" y
      // "denegado" serian indistinguibles.
      const vendedorB = await clienteComo(B.correo, B.password)
      const { data: borradoPorB, error: errorB } = await vendedorB
        .from('imagenes_propiedad').delete().eq('id', id).select('id')
      expect(errorB).toBeNull()
      expect(borradoPorB ?? []).toHaveLength(0)

      // Y sigue en la base, leido con service_role, que salta RLS.
      const { data: sigueViva } = await admin
        .from('imagenes_propiedad').select('id').eq('id', id)
      expect(sigueViva).toHaveLength(1)

      // Caso positivo: el super_admin si la borra.
      const moderador = await clienteComo(MODERADOR.correo, MODERADOR.password)
      const { data: borradoPorAdmin, error: errorAdmin } = await moderador
        .from('imagenes_propiedad').delete().eq('id', id).select('id')
      expect(errorAdmin).toBeNull()
      expect(borradoPorAdmin).toHaveLength(1)

      const { data: yaNoEsta } = await admin
        .from('imagenes_propiedad').select('id').eq('id', id)
      expect(yaNoEsta ?? []).toHaveLength(0)
    })

    it('el super_admin CORRIGE el alt_text de una imagen ajena; el vendedor B no', async () => {
      const id = await imagenSobrePropiedadDeA('editar')
      const admin = clienteAdmin()

      const vendedorB = await clienteComo(B.correo, B.password)
      const { data: editadoPorB, error: errorB } = await vendedorB
        .from('imagenes_propiedad')
        .update({ alt_text: 'Texto puesto por un intruso' }).eq('id', id)
        .select('id')
      expect(errorB).toBeNull()
      expect(editadoPorB ?? []).toHaveLength(0)

      const moderador = await clienteComo(MODERADOR.correo, MODERADOR.password)
      const { data: editadoPorAdmin, error: errorAdmin } = await moderador
        .from('imagenes_propiedad')
        .update({ alt_text: 'Alt corregido por moderacion' }).eq('id', id)
        .select('id, alt_text')
      expect(errorAdmin).toBeNull()
      expect(editadoPorAdmin).toHaveLength(1)
      expect(editadoPorAdmin![0].alt_text).toBe('Alt corregido por moderacion')

      // El WITH CHECK explicito de la politica no debe dejar pasar una fila
      // que quede fuera del predicado por otra via: el CHECK de la columna
      // sigue en pie tambien para el moderador.
      const { error: errorAltCorto } = await moderador
        .from('imagenes_propiedad').update({ alt_text: 'ab' }).eq('id', id).select('id')
      expect(errorAltCorto?.code).toBe('23514')

      await admin.from('imagenes_propiedad').delete().eq('id', id)
    })

  })
})
