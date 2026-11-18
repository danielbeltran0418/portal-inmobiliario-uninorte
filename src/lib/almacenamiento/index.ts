import 'server-only'
import { crearAlmacenR2 } from './r2'
import type { AlmacenObjetos } from './tipos'

export * from './tipos'

let almacenActivo: AlmacenObjetos | null = null

/** Devuelve el almacén de producción (R2), creado la primera vez que se necesita. */
export function obtenerAlmacen(): AlmacenObjetos {
  almacenActivo ??= crearAlmacenR2()
  return almacenActivo
}

/** Sustituye el almacén singleton. Solo para pruebas; pasar null lo restablece. */
export function establecerAlmacenParaPruebas(almacen: AlmacenObjetos | null): void {
  almacenActivo = almacen
}
