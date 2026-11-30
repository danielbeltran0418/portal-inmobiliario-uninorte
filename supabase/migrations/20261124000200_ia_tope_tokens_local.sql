-- Tope de tokens por conversación del chat con IA: de 15000 a 80000.
--
-- El tope de 15000 se puso cuando la IA era una API de pago (OpenAI/Gemini),
-- para acotar el costo. Ahora el modelo es local (Ollama) y el asistente usa
-- acciones: cada respuesta son 2 o 3 llamadas al modelo y cada una reenvía el
-- prompt (~2000 tokens). Con 15000, la conversación se cerraba al cuarto
-- mensaje y el comprador no llegaba a agendar la visita.
--
-- 80000 alcanza para los 10 turnos que ya limita esta misma función. Los demás
-- frenos no cambian: 10 turnos por conversación, 5 mensajes por minuto y 3
-- conversaciones activas por comprador.
--
-- Es la misma función de 20261010000100 con solo ese número cambiado.

CREATE OR REPLACE FUNCTION public.registrar_mensaje_comprador_ia(
  p_conversacion_id uuid,
  p_comprador_id    uuid,
  p_contenido       text
) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_conv     public.conversaciones_ia%ROWTYPE;
  v_turnos   integer;
  v_tokens   bigint;
  v_minuto   integer;
BEGIN
  SELECT * INTO v_conv
  FROM public.conversaciones_ia
  WHERE id = p_conversacion_id AND comprador_id = p_comprador_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN 'no_encontrada';
  END IF;

  IF v_conv.estado_conversacion = 'cerrada' THEN
    RETURN 'cerrada';
  END IF;

  SELECT count(*) FILTER (WHERE emisor = 'comprador'),
         coalesce(sum(coalesce(tokens_entrada, 0) + coalesce(tokens_salida, 0)), 0),
         count(*) FILTER (WHERE emisor = 'comprador' AND creado_en > now() - interval '1 minute')
    INTO v_turnos, v_tokens, v_minuto
  FROM public.mensajes_ia
  WHERE conversacion_id = p_conversacion_id;

  IF v_turnos >= 10 THEN
    UPDATE public.conversaciones_ia
       SET estado_conversacion = 'cerrada', actualizado_en = now()
     WHERE id = p_conversacion_id;
    INSERT INTO public.mensajes_ia
      (conversacion_id, comprador_id, vendedor_id, emisor, contenido, tokens_entrada, tokens_salida, modelo)
    VALUES
      (p_conversacion_id, v_conv.comprador_id, v_conv.vendedor_id, 'agente_ia',
       'He transferido tu historial y tus datos directamente al vendedor para que te brinde atención personalizada. ¡Muchas gracias por tu interés!',
       0, 0, 'sistema');
    RETURN 'tope_turnos';
  END IF;

  IF v_tokens >= 80000 THEN
    UPDATE public.conversaciones_ia
       SET estado_conversacion = 'cerrada', actualizado_en = now()
     WHERE id = p_conversacion_id;
    RETURN 'tope_tokens';
  END IF;

  IF v_minuto >= 5 THEN
    RETURN 'rate_limit';
  END IF;

  IF public.conversacion_excede_concurrencia(p_conversacion_id) THEN
    RETURN 'concurrencia';
  END IF;

  INSERT INTO public.mensajes_ia
    (conversacion_id, comprador_id, vendedor_id, emisor, contenido, tokens_entrada, tokens_salida, modelo)
  VALUES
    (p_conversacion_id, v_conv.comprador_id, v_conv.vendedor_id, 'comprador', p_contenido, 0, 0, 'usuario');

  RETURN 'ok';
END;
$$;

-- Solo el servidor (service_role) la llama: el comprador_id lo pone el server
-- action desde getUser(), nunca el navegador.
REVOKE EXECUTE ON FUNCTION public.registrar_mensaje_comprador_ia(uuid, uuid, text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.registrar_mensaje_comprador_ia(uuid, uuid, text)
  TO service_role;
