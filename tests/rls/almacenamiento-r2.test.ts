import { describe, it, expect } from 'vitest'
import { consultar } from './ayudantes-citas'

// La migracion 20261118000100_almacenamiento_r2 retira las politicas de
// storage.objects y el bucket 'propiedades'. Las fotos viven en Cloudflare R2 y
// su autorizacion esta en el servidor, asi que lo que se comprueba aqui es el
// estado de la base. PostgREST no expone pg_policies ni storage.buckets, por eso
// se consulta por SQL directo.

interface Nombre {
  nombre: string
}

describe('almacenamiento en R2: Supabase Storage ya no gobierna las fotos', () => {
  it('no queda ninguna politica RLS sobre storage.objects', async () => {
    const politicas = await consultar<Nombre>(
      `SELECT policyname AS nombre FROM pg_policies WHERE schemaname = 'storage'`,
    )
    expect(politicas).toEqual([])
  })

  it('CASO POSITIVO de la misma consulta: pg_policies si ve las politicas de public', async () => {
    // Sin este control, un catalogo vacio o mal consultado daria el mismo []
    // que el caso de arriba y la prueba no demostraria nada.
    const politicas = await consultar<Nombre>(
      `SELECT policyname AS nombre FROM pg_policies
        WHERE schemaname = 'public' AND tablename = 'imagenes_propiedad'
          AND policyname = 'imagenes_lectura_dueno'`,
    )
    expect(politicas).toEqual([{ nombre: 'imagenes_lectura_dueno' }])
  })

  it('storage.buckets no tiene el bucket propiedades', async () => {
    const buckets = await consultar<{ id: string }>(
      `SELECT id FROM storage.buckets WHERE id = $1`,
      ['propiedades'],
    )
    expect(buckets).toEqual([])
  })

  it('CASO POSITIVO de la misma consulta: storage.buckets existe y es legible', async () => {
    // Si la tabla no existiera, la consulta de arriba fallaria en vez de devolver [].
    const [fila] = await consultar<{ existe: boolean }>(
      `SELECT to_regclass('storage.buckets') IS NOT NULL AS existe`,
    )
    expect(fila?.existe).toBe(true)
  })
})
