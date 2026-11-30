-- Registro de idempotencia de los workers de RabbitMQ (proyecto Uninorte, Fase 2).
--
-- RabbitMQ entrega cada mensaje AL MENOS una vez: si un worker muere después de
-- hacer el trabajo y antes de confirmar, el mensaje vuelve a la cola. Antes de
-- ejecutar una tarea el worker consulta esta tabla con (tarea, id) y, si ya está,
-- la confirma sin repetirla. El id lo pone quien publica: un UUID para tareas
-- sueltas, o una clave determinista ('busquedas.notificar:2026-11-18') para que
-- el envío diario no salga dos veces aunque haya dos programadores.
--
-- Solo la toca el worker, con la clave service_role (salta RLS). Ningún usuario
-- la lee ni la escribe: RLS activa SIN políticas y todos los privilegios
-- revocados a anon y authenticated (pg_default_acl se los da al crear la tabla).

CREATE TABLE public.tareas_procesadas (
  tarea        text        NOT NULL CHECK (char_length(tarea) BETWEEN 1 AND 100),
  id           text        NOT NULL CHECK (char_length(id) BETWEEN 1 AND 200),
  procesada_en timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tarea, id)
);

CREATE INDEX tareas_procesadas_fecha_idx ON public.tareas_procesadas (procesada_en);

ALTER TABLE public.tareas_procesadas ENABLE ROW LEVEL SECURITY;

REVOKE SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER, MAINTAIN
  ON public.tareas_procesadas FROM anon;
REVOKE SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER, MAINTAIN
  ON public.tareas_procesadas FROM authenticated;

COMMENT ON TABLE public.tareas_procesadas IS
  'Idempotencia de los workers de RabbitMQ: (tarea, id) de cada mensaje ya procesado. Solo service_role.';
