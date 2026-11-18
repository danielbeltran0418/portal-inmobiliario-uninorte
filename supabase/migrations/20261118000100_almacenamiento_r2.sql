-- Las fotos pasan de Supabase Storage a Cloudflare R2 (proyecto Uninorte, Fase 1).
--
-- Qué cambia:
--   * R2 no consulta Postgres: la autorización de lectura, escritura y borrado de
--     archivos vive ahora en el servidor (src/lib/imagenes/firmar.ts,
--     acciones-imagenes.ts, /imagen/[id]), siempre a partir de filas de
--     imagenes_propiedad leídas o borradas CON RLS.
--   * Por eso las políticas sobre storage.objects ya no gobiernan nada y se retiran:
--     dejarlas daría la falsa impresión de que protegen los archivos.
--   * El bucket 'propiedades' de storage.buckets también se retira. El bucket real
--     se crea en Cloudflare (ver docs/R2.md).
--
-- Qué NO cambia:
--   * imagenes_propiedad.ruta_storage conserva el nombre y el formato
--     <vendedor>/<propiedad>/<uuid>.webp, que ahora es la clave del objeto en R2.
--   * limpieza_almacenamiento y su trigger siguen igual: la cola la drena
--     eliminarPropiedad() borrando en R2.
--
-- Las tablas storage.* las crea infra/db/storage-compat.sql solo para que las
-- migraciones históricas se puedan aplicar; tras esta migración nadie las usa.

DROP POLICY IF EXISTS storage_propiedades_lectura ON storage.objects;
DROP POLICY IF EXISTS storage_propiedades_escritura ON storage.objects;
DROP POLICY IF EXISTS storage_propiedades_borrado ON storage.objects;
DROP POLICY IF EXISTS storage_propiedades_lectura_super_admin ON storage.objects;
DROP POLICY IF EXISTS storage_propiedades_borrado_super_admin ON storage.objects;

DELETE FROM storage.objects WHERE bucket_id = 'propiedades';
DELETE FROM storage.buckets WHERE id = 'propiedades';
