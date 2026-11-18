# Tiempo real (WebSocket)

Cuando el asistente responde un lead, el chat del comprador y la bandeja del
vendedor se actualizan solos, sin recargar. Lo hace un servidor WebSocket propio
(`ws`) que reenvía eventos de RabbitMQ.

```bash
npm run tiempo-real       # ws://127.0.0.1:56380
```

## Recorrido de un evento

1. Algo cambia: el worker termina `lead.atender`, o el comprador recibe la
   respuesta del asistente en el chat.
2. Se publica `conversacion.actualizada` en el exchange `portal.eventos`
   (topic), con **solo ids** y la lista de destinatarios (comprador y vendedor).
   Los mensajes no son persistentes y caducan a los 10 s: un aviso viejo no
   sirve.
3. El servidor WebSocket lo consume con una cola exclusiva y lo entrega
   únicamente a las conexiones de esos usuarios, sin la lista de destinatarios.
4. El navegador (`RefrescoEnVivo`) llama a `router.refresh()`. El render del
   servidor vuelve a leer con la sesión del usuario y RLS decide qué ve: un
   evento mal enrutado no puede filtrar ningún dato.

## Autenticación en el handshake

- El navegador pide `GET /api/tiempo-real/ticket`. Con sesión
  (`auth.getUser()` en el servidor) recibe un JWT HS256 de **60 s**, firmado con
  `TIEMPO_REAL_SECRETO`, con emisor y audiencia propios (no sirve contra
  Supabase).
- Abre `new WebSocket(url, ['portal.v1', ticket])`: el ticket viaja en
  `Sec-WebSocket-Protocol`, no en la URL, así que no queda en ningún registro de
  peticiones.
- Antes de aceptar, el servidor exige:
  - un `Origin` permitido (`NEXT_PUBLIC_APP_URL`); otro sitio no puede abrir la
    conexión en nombre del usuario: 403;
  - un ticket válido y vigente; si no: 401;
  - como mucho 10 conexiones por usuario; si no: 429.
- A la hora, el servidor cierra con el código 4000 y el navegador reconecta con
  un ticket nuevo. Una sesión cerrada deja de recibir avisos.

## Keep-alive y reconexión

| Lado | Mecanismo |
|---|---|
| Servidor | `ping` de protocolo cada 30 s; si una conexión no respondió `pong` al anterior, `terminate()` |
| Servidor → navegador | mensaje `{tipo:'latido'}` cada 30 s (el navegador no ve los ping) |
| Navegador | sin ningún mensaje en 75 s da la conexión por muerta y la cierra |
| Navegador | reconexión con espera exponencial (1 s, 2 s, 4 s… hasta 30 s) y jitter |

Sin el servidor WebSocket, o sin `TIEMPO_REAL_SECRETO`, las páginas funcionan
igual; solo no se actualizan solas.

## Pruebas

- `tests/unit/tiempo-real-servidor.test.ts`: el servidor real con clientes `ws`
  reales. Cubre origen, ticket, límite por usuario, entrega solo a los
  destinatarios, cierre sin `pong` y duración máxima. Cada control pasó por un
  ciclo de falsificación.
- Unitarias del ticket, los esquemas, la reconexión, la CSP y la ruta del
  ticket.
