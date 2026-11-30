-- RAG local con pgvector (proyecto Uninorte, Fase 3).
--
-- Dos índices vectoriales, con embeddings de Ollama (modelo bge-m3, 1024
-- dimensiones, multilingüe):
--
--   propiedades_embeddings   un vector por propiedad PUBLICADA, calculado por
--                            el worker de la cola propiedad.indexar. Alimenta la
--                            búsqueda semántica del catálogo y las alternativas
--                            que el asistente puede sugerir.
--   conocimiento_fragmentos  la base de conocimiento del portal (políticas de
--                            visitas, seguridad, proceso), en fragmentos, cargada
--                            desde docs/conocimiento con npm run ia:indexar.
--
-- Acceso: las dos tablas tienen RLS SIN políticas y todos los privilegios
-- revocados a anon y authenticated. Solo service_role (el worker) escribe. La
-- lectura pública pasa por dos funciones SECURITY DEFINER que devuelven lo
-- mínimo: ids y similitud de propiedades publicadas, o el texto de los
-- fragmentos (que es público por diseño). Nunca devuelven el vector.

CREATE EXTENSION IF NOT EXISTS vector WITH SCHEMA extensions;

-- ── Propiedades ──────────────────────────────────────────────────────────────

CREATE TABLE public.propiedades_embeddings (
  propiedad_id   uuid PRIMARY KEY REFERENCES public.propiedades(id) ON DELETE CASCADE,
  modelo         text NOT NULL CHECK (char_length(modelo) BETWEEN 1 AND 100),
  -- sha256 del texto indexado: si no cambió, el worker no recalcula.
  huella         text NOT NULL CHECK (huella ~ '^[0-9a-f]{64}$'),
  embedding      extensions.vector(1024) NOT NULL,
  actualizado_en timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX propiedades_embeddings_hnsw_idx
  ON public.propiedades_embeddings USING hnsw (embedding extensions.vector_cosine_ops);

ALTER TABLE public.propiedades_embeddings ENABLE ROW LEVEL SECURITY;
REVOKE SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER, MAINTAIN
  ON public.propiedades_embeddings FROM anon;
REVOKE SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER, MAINTAIN
  ON public.propiedades_embeddings FROM authenticated;

-- ── Base de conocimiento ─────────────────────────────────────────────────────

CREATE TABLE public.conocimiento_fragmentos (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  fuente         text NOT NULL CHECK (char_length(fuente) BETWEEN 1 AND 200),
  orden          integer NOT NULL CHECK (orden >= 0),
  titulo         text NOT NULL CHECK (char_length(titulo) BETWEEN 1 AND 200),
  contenido      text NOT NULL CHECK (char_length(contenido) BETWEEN 1 AND 4000),
  modelo         text NOT NULL CHECK (char_length(modelo) BETWEEN 1 AND 100),
  embedding      extensions.vector(1024) NOT NULL,
  actualizado_en timestamptz NOT NULL DEFAULT now(),
  UNIQUE (fuente, orden)
);

CREATE INDEX conocimiento_fragmentos_hnsw_idx
  ON public.conocimiento_fragmentos USING hnsw (embedding extensions.vector_cosine_ops);

ALTER TABLE public.conocimiento_fragmentos ENABLE ROW LEVEL SECURITY;
REVOKE SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER, MAINTAIN
  ON public.conocimiento_fragmentos FROM anon;
REVOKE SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER, MAINTAIN
  ON public.conocimiento_fragmentos FROM authenticated;

-- ── Búsqueda de propiedades ──────────────────────────────────────────────────
-- Devuelve solo ids de propiedades PUBLICADAS, ordenadas por similitud coseno.
-- El filtro por estado va aquí dentro: un embedding que quedó viejo de una
-- propiedad despublicada (si el worker aún no lo borró) nunca sale.

CREATE FUNCTION public.buscar_propiedades_semanticas(
  p_embedding     extensions.vector(1024),
  p_limite        integer DEFAULT 50,
  p_similitud_min double precision DEFAULT 0.0,
  p_excluir       uuid DEFAULT NULL
)
RETURNS TABLE (propiedad_id uuid, similitud double precision)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT e.propiedad_id,
         1 - (e.embedding OPERATOR(extensions.<=>) p_embedding) AS similitud
    FROM public.propiedades_embeddings e
    JOIN public.propiedades p ON p.id = e.propiedad_id
   WHERE p.estado = 'publicada'
     AND (p_excluir IS NULL OR e.propiedad_id <> p_excluir)
     AND 1 - (e.embedding OPERATOR(extensions.<=>) p_embedding) >= p_similitud_min
   ORDER BY e.embedding OPERATOR(extensions.<=>) p_embedding
   LIMIT least(greatest(coalesce(p_limite, 50), 1), 200);
$$;

REVOKE EXECUTE ON FUNCTION public.buscar_propiedades_semanticas(extensions.vector, integer, double precision, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.buscar_propiedades_semanticas(extensions.vector, integer, double precision, uuid)
  TO anon, authenticated, service_role;

-- ── Búsqueda en la base de conocimiento ──────────────────────────────────────

CREATE FUNCTION public.buscar_conocimiento(
  p_embedding     extensions.vector(1024),
  p_limite        integer DEFAULT 4,
  p_similitud_min double precision DEFAULT 0.0
)
RETURNS TABLE (titulo text, contenido text, fuente text, similitud double precision)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT f.titulo, f.contenido, f.fuente,
         1 - (f.embedding OPERATOR(extensions.<=>) p_embedding) AS similitud
    FROM public.conocimiento_fragmentos f
   WHERE 1 - (f.embedding OPERATOR(extensions.<=>) p_embedding) >= p_similitud_min
   ORDER BY f.embedding OPERATOR(extensions.<=>) p_embedding
   LIMIT least(greatest(coalesce(p_limite, 4), 1), 10);
$$;

REVOKE EXECUTE ON FUNCTION public.buscar_conocimiento(extensions.vector, integer, double precision) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.buscar_conocimiento(extensions.vector, integer, double precision)
  TO anon, authenticated, service_role;

COMMENT ON TABLE public.propiedades_embeddings IS
  'Embeddings (bge-m3, 1024) de propiedades publicadas. Escribe solo el worker (service_role). Se lee por buscar_propiedades_semanticas().';
COMMENT ON TABLE public.conocimiento_fragmentos IS
  'Base de conocimiento del portal para RAG. Escribe solo npm run ia:indexar (service_role). Se lee por buscar_conocimiento().';
