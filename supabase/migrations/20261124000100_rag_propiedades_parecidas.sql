-- Alternativas del asistente: propiedades parecidas a UNA PROPIEDAD.
--
-- Antes el asistente buscaba alternativas con el embedding de la pregunta del
-- comprador. Una pregunta como "¿hay algo parecido más barato?" no se parece a
-- ninguna ficha, así que no volvía nada y el modelo inventaba propiedades con
-- enlaces falsos. Aquí se compara el vector guardado de la propiedad con el de
-- las demás, sin que el vector salga de la base (el comprador no puede leer
-- propiedades_embeddings).
--
-- Mismas garantías que buscar_propiedades_semanticas:
--   - solo devuelve ids de propiedades PUBLICADAS, y nunca el vector;
--   - el ORIGEN también tiene que estar publicado: el vector de un borrador o
--     de una propiedad pausada no se puede usar como sonda;
--   - la propiedad de origen nunca sale en su propia lista.

CREATE FUNCTION public.buscar_propiedades_parecidas(
  p_propiedad_id  uuid,
  p_limite        integer DEFAULT 50,
  p_similitud_min double precision DEFAULT 0.0
)
RETURNS TABLE (propiedad_id uuid, similitud double precision)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT e.propiedad_id,
         1 - (e.embedding OPERATOR(extensions.<=>) o.embedding) AS similitud
    FROM public.propiedades_embeddings o
    JOIN public.propiedades po ON po.id = o.propiedad_id AND po.estado = 'publicada'
    JOIN public.propiedades_embeddings e ON e.propiedad_id <> o.propiedad_id
    JOIN public.propiedades p ON p.id = e.propiedad_id AND p.estado = 'publicada'
   WHERE o.propiedad_id = p_propiedad_id
     AND 1 - (e.embedding OPERATOR(extensions.<=>) o.embedding) >= p_similitud_min
   ORDER BY e.embedding OPERATOR(extensions.<=>) o.embedding
   LIMIT least(greatest(coalesce(p_limite, 50), 1), 200);
$$;

REVOKE EXECUTE ON FUNCTION public.buscar_propiedades_parecidas(uuid, integer, double precision) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.buscar_propiedades_parecidas(uuid, integer, double precision)
  TO anon, authenticated, service_role;

COMMENT ON FUNCTION public.buscar_propiedades_parecidas(uuid, integer, double precision) IS
  'Propiedades publicadas parecidas a otra publicada (alternativas del asistente). Solo ids y similitud; nunca el vector.';
