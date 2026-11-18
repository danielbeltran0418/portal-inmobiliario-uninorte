-- Compatibilidad mínima con el esquema de Supabase Storage.
--
-- Por qué existe: seis migraciones históricas crean el bucket 'propiedades' y sus
-- políticas sobre storage.buckets y storage.objects. Esas tablas normalmente las crea
-- el servicio Storage de Supabase, que en esta arquitectura NO corre: los archivos
-- viven en Cloudflare R2. Las migraciones ya aplicadas no se editan, así que el
-- migrador crea aquí solo las columnas y funciones que ellas usan.
--
-- Nadie lee ni escribe estas tablas en tiempo de ejecución. La Fase 1 (R2) agrega una
-- migración que retira las políticas y esta dependencia.
--
-- Idempotente: se ejecuta en cada arranque del migrador.

CREATE SCHEMA IF NOT EXISTS storage;

CREATE TABLE IF NOT EXISTS storage.buckets (
  id text PRIMARY KEY,
  name text NOT NULL UNIQUE,
  owner uuid,
  public boolean NOT NULL DEFAULT false,
  file_size_limit bigint,
  allowed_mime_types text[],
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS storage.objects (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  bucket_id text REFERENCES storage.buckets (id),
  name text,
  owner uuid,
  metadata jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (bucket_id, name)
);

ALTER TABLE storage.buckets ENABLE ROW LEVEL SECURITY;
ALTER TABLE storage.objects ENABLE ROW LEVEL SECURITY;

-- Mismo comportamiento que la función de Supabase: los segmentos de carpeta de la ruta.
CREATE OR REPLACE FUNCTION storage.foldername(name text)
RETURNS text[]
LANGUAGE sql
IMMUTABLE
SET search_path = ''
AS $$
  SELECT (pg_catalog.string_to_array(name, '/'))[1:pg_catalog.array_length(pg_catalog.string_to_array(name, '/'), 1) - 1]
$$;

-- Mismo dueño que en Supabase, y postgres como miembro: así las migraciones (que
-- corren como postgres) pueden crear políticas sobre estas tablas.
ALTER TABLE storage.buckets OWNER TO supabase_storage_admin;
ALTER TABLE storage.objects OWNER TO supabase_storage_admin;
ALTER FUNCTION storage.foldername(text) OWNER TO supabase_storage_admin;
GRANT supabase_storage_admin TO postgres;

REVOKE ALL ON ALL TABLES IN SCHEMA storage FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION storage.foldername(text) FROM PUBLIC;
GRANT USAGE ON SCHEMA storage TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION storage.foldername(text) TO anon, authenticated, service_role;
