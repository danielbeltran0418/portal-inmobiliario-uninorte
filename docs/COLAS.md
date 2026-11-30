# Colas y workers (RabbitMQ)

Las tareas lentas o periódicas salen del ciclo de la petición y las hace un
proceso aparte, los **workers**, que consume de RabbitMQ. El código vive en
`src/lib/colas/`.

## Cómo correrlo

```bash
npm run infra:arriba      # levanta rabbitmq (y el resto) con docker-compose
npm run workers           # consume las colas; Ctrl+C espera lo que está en curso
npm run programador       # publica las tareas diarias (reemplaza los cron de Vercel)
```

Para disparar una tarea diaria a mano:

```bash
npm run programador -- --ahora busquedas.notificar
```

Consola de RabbitMQ: http://127.0.0.1:56373 (usuario `portal`, contraseña
`RABBITMQ_PASSWORD` de `.env.docker`). Correos atrapados: http://127.0.0.1:56324.

## Tareas

| Tarea | Quién la publica | Qué hace el worker |
|---|---|---|
| `lead.atender` | formulario de contacto y "Agendar visita" | abre la conversación del asistente |
| `cita.avisar` | reservar, mover o cancelar una visita | correo a la otra parte |
| `leads.barrer` | programador, 06:00 UTC | atiende leads nuevos sin conversación |
| `busquedas.notificar` | programador, 08:00 UTC | envía las alertas de búsquedas guardadas |
| `propiedad.indexar` | editar o cambiar el estado de una propiedad; `npm run ia:indexar` | recalcula o retira su embedding (ver docs/RAG.md) |

Los contratos (esquemas zod) están en `src/lib/colas/contratos.ts`. Quien publica
valida antes de enviar y el worker vuelve a validar al recibir.

Si el broker no responde, las acciones de la app ejecutan la tarea en línea
(`encolarOEjecutar`): el usuario no pierde el resultado.

## Topología y garantías

- `portal.tareas` (direct) enruta cada tarea a su cola `portal.<tarea>`.
- **Reintentos:** si el manejador falla, el mensaje se republica en
  `portal.<tarea>.reintento` con `expiration` de 5 s, 30 s y 2 min. Al vencer,
  RabbitMQ lo devuelve solo a la cola de trabajo. Son 4 intentos en total.
- **DLQ:** lo que agota los intentos, lo que lanza `ErrorPermanente` o lo que no
  cumple el contrato va a `portal.muertos`, con la cabecera `x-portal-motivo`.
- **Al menos una vez + idempotencia:** el ack se hace solo cuando el trabajo
  terminó o el mensaje ya quedó republicado con confirmación del broker. Antes de
  trabajar, el worker consulta `public.tareas_procesadas` por `(tarea, id)`. El
  programador usa ids deterministas (`busquedas.notificar:2026-11-18`), así que
  dos programadores no duplican el envío diario.

Limitación conocida: RabbitMQ solo expira el mensaje que está al frente de la
cola de reintento, así que uno con espera corta puede quedar detrás de otro con
espera larga. Con estas demoras el efecto es, como mucho, un retraso.

## Pruebas

```bash
npm run test:colas        # integración contra el broker real (detén los workers antes)
```
