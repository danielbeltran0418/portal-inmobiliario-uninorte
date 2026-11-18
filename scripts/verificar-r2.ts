// Comprueba de punta a punta la configuración de Cloudflare R2 (docs/R2.md).
// Uso: npm run verificar:r2   (lee .env.local)
//
// Pasos: subir -> existe -> descargar con URL firmada -> rechazo sin firma -> borrar.
// Nunca imprime claves ni URLs firmadas.
import { randomUUID } from 'node:crypto'
import { crearAlmacenR2 } from '../src/lib/almacenamiento/r2'
import { ErrorAlmacen } from '../src/lib/almacenamiento/tipos'

const CONTENIDO = new TextEncoder().encode(`verificacion-r2 ${new Date().toISOString()}`)

function paso(nombre: string, ok: boolean, detalle = ''): void {
  console.log(`${ok ? 'OK   ' : 'FALLA'} ${nombre}${detalle ? ` (${detalle})` : ''}`)
  if (!ok) process.exit(1)
}

async function main(): Promise<void> {
  let almacen
  try {
    almacen = crearAlmacenR2()
  } catch (e) {
    paso('configuración', false, e instanceof ErrorAlmacen ? e.message : 'error desconocido')
    return
  }
  paso('configuración', true)

  const ruta = `${randomUUID()}/${randomUUID()}/${randomUUID()}.webp`
  try {
    await almacen.subir(ruta, CONTENIDO, 'image/webp')
    paso('subir', true)
    paso('existe', await almacen.existe(ruta))

    const url = await almacen.firmarLectura(ruta, 60)
    const firmada = await fetch(url)
    const cuerpo = new Uint8Array(await firmada.arrayBuffer())
    paso('descargar con URL firmada', firmada.ok && cuerpo.length === CONTENIDO.length, `HTTP ${firmada.status}`)

    const sinFirma = await fetch(url.split('?')[0]!)
    paso('sin firma se rechaza', sinFirma.status === 400 || sinFirma.status === 401 || sinFirma.status === 403, `HTTP ${sinFirma.status}`)
  } finally {
    const borradas = await almacen.borrar([ruta])
    paso('borrar', borradas.includes(ruta))
  }
  paso('ya no existe', !(await almacen.existe(ruta)))
  console.log('R2 configurado correctamente.')
}

main().catch(() => {
  console.error('FALLA inesperada. Revisa las variables R2_* en .env.local y la guía docs/R2.md.')
  process.exit(1)
})
