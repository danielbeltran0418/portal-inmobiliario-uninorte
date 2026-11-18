import { ErrorAlmacen, esRutaValida, type AlmacenObjetos } from './tipos'

export interface ObjetoMemoria {
  contenido: Uint8Array
  tipo: string
}

export type AlmacenMemoria = AlmacenObjetos & {
  objetos: Map<string, ObjetoMemoria>
}

function validarRuta(ruta: string): void {
  if (!esRutaValida(ruta)) {
    throw new ErrorAlmacen('FALLO', 'Ruta de objeto inválida')
  }
}

/** Almacén en memoria con la misma validación de rutas que R2. Pensado para pruebas. */
export function crearAlmacenMemoria(): AlmacenMemoria {
  const objetos = new Map<string, ObjetoMemoria>()

  return {
    objetos,

    async subir(ruta, contenido, tipoContenido) {
      validarRuta(ruta)
      objetos.set(ruta, { contenido: new Uint8Array(contenido), tipo: tipoContenido })
    },

    async borrar(rutas) {
      const borradas: string[] = []
      for (const ruta of rutas) {
        if (!esRutaValida(ruta)) continue
        // Borrar un objeto ausente también cuenta como éxito.
        objetos.delete(ruta)
        borradas.push(ruta)
      }
      return borradas
    },

    async existe(ruta) {
      validarRuta(ruta)
      return objetos.has(ruta)
    },

    async firmarLectura(ruta, segundos) {
      validarRuta(ruta)
      return `memoria://${ruta}?expira=${segundos}`
    },
  }
}
