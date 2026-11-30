# Guion de la exposición — Entrega 2

Portal Inmobiliario · Diseño de Software I. Duración: unos **12 minutos**, más preguntas.
Cada bloque dice qué mostrar y qué decir; las frases son una guía, no hay que leerlas palabra por palabra.

---

## 1. Portada · 30 s

> Buenas. Presentamos la Entrega 2 del Portal Inmobiliario. En la primera entrega el portal vivía en la nube: Supabase, Vercel y una IA externa. En esta entrega lo llevamos a una arquitectura que corre completa en nuestro equipo y cumplimos seis requisitos nuevos: fotos en Cloudflare R2, un asistente con RAG sobre un modelo local, base de datos local, RabbitMQ con workers, WebSockets y los diagramas en Mermaid.

## 2. Qué cambia respecto a la Entrega 1 · 1 min

Señalar la tabla fila por fila, sin detenerse demasiado.

> Esta tabla resume el cambio. La base de datos y la autenticación pasaron de Supabase en la nube a Supabase autoalojado en docker-compose. Las fotos salieron de Supabase Storage y ahora están en Cloudflare R2. El asistente dejó OpenAI y Gemini y ahora corre en nuestra GPU con Ollama. Hay dos piezas nuevas: la base vectorial con pgvector y el tiempo real con WebSockets. Lo que antes hacían `after()` y el cron de Vercel ahora lo hace RabbitMQ con workers. Y el correo de pruebas va a Mailpit.

## 3. Los seis requisitos · 1 min

> Estos son los seis requisitos y cómo quedó cada uno. Los vamos a ver uno por uno, pero la idea general es que nada cambió para el usuario: las reglas de negocio de la Entrega 1 siguen iguales. Lo que cambió es dónde y cómo corre cada pieza.

## 4. Arquitectura · 1 min 30 s

Recorrer el diagrama de izquierda a derecha.

> El navegador entra por HTTPS al `proxy.ts` de Next.js, que pone la política de seguridad y revisa la sesión. Las páginas y las server actions hablan con Supabase a través de un gateway nginx: GoTrue para la autenticación y PostgREST para los datos, todo sobre Postgres 17 con RLS y pgvector.
>
> Lo que es lento no se hace dentro de la petición: se publica como tarea en RabbitMQ y lo resuelven los workers, que hablan con Ollama y con el correo. Cuando algo cambia, RabbitMQ le avisa al servidor WebSocket y este al navegador. Las fotos van directo a R2 por el protocolo S3.

## 5. Requisito 1 — Fotos en Cloudflare R2 · 1 min

> Cuando el vendedor sube una foto, el servidor primero comprueba que la propiedad sea suya. Después `sharp` la pasa a WebP y le quita los metadatos EXIF y la ubicación GPS. Se sube a R2 con credenciales que solo tiene el servidor, y si la fila en la base no se guarda, se borra el objeto para no dejar basura.
>
> Para verla, la ruta `/imagen/[id]` revisa que la propiedad esté publicada y redirige a una URL firmada que dura 10 minutos. El bucket nunca es público. Y como todo pasa por la interfaz `AlmacenObjetos`, podríamos cambiar de proveedor sin tocar las pantallas.

## 6. Requisito 2 — Asistente con RAG local · 2 min

Esta es la diapositiva más fuerte: tomarse el tiempo. Si se puede, hacer la demo aquí (ver el final).

> Cuando el comprador escribe, bge-m3 convierte el mensaje en un vector de 1024 dimensiones. Con ese vector, pgvector trae las políticas del portal y las propiedades parecidas, solo las publicadas. Con ese contexto, qwen2.5 de 7 mil millones de parámetros responde, y lo hace con salida estructurada: una acción y un mensaje. El código es el que ejecuta la acción, por ejemplo consultar los horarios del vendedor o proponer una cita.
>
> Lo más interesante fue lo que aprendimos con el modelo real. Las llamadas a herramientas llegaban rotas, así que pasamos a un esquema JSON con rondas limitadas. Un modelo de 7B lee mal las fechas, así que el día y la hora los saca el código del mensaje del comprador. Y llegó a inventar apartamentos con enlaces falsos, así que agregamos una salvaguarda que bloquea enlaces y precios que no salgan de la base. La respuesta tarda entre 10 y 31 segundos en nuestra GPU.

## 7. Requisito 3 — Todo local con un comando · 45 s

> Todo esto se levanta con un solo comando, `npm run portal:arriba`. En el diagrama se ven los contenedores: la app, los workers, el programador, el servidor de tiempo real, el gateway, RabbitMQ, Ollama, GoTrue, PostgREST, Mailpit y Postgres. Todos los puertos escuchan solo en 127.0.0.1, así que nada queda expuesto a la red. Ollama usa la GPU del equipo, y lo único externo es Cloudflare R2 para las fotos.

## 8. Requisito 4 — RabbitMQ · 1 min

> La regla fue: nada lento dentro de la petición del usuario. El publicador manda la tarea al exchange `portal.tareas` y cada tipo de tarea tiene su cola. Si el worker la procesa bien, confirma y la anota en `tareas_procesadas`, para que una tarea entregada dos veces no se ejecute dos veces. Si falla, se reintenta a los 5 segundos, a los 30 y a los 2 minutos. Al cuarto fallo va a la cola de muertos con el motivo, para revisarla. Y el programador reemplaza al cron de Vercel: publica las tareas diarias.

## 9. Requisito 5 — WebSockets · 1 min

> Para que el chat se actualice solo, el navegador pide primero un ticket JWT que dura 60 segundos. Con él abre el WebSocket, y el servidor valida el ticket y el origen. Cuando el worker termina una respuesta de la IA, publica un evento en RabbitMQ y el servidor se lo reenvía al navegador.
>
> El evento solo lleva identificadores, no datos personales: el navegador vuelve a pedir los datos con su propia sesión, y RLS decide qué puede ver. Para el keep-alive hay un ping cada 30 segundos y se cierra la conexión que no responde. Si se cae, el navegador se reconecta esperando cada vez un poco más, y cada hora se fuerza un cierre para renovar el ticket.

## 10. Pruebas e integración continua · 1 min

> Tenemos 1.272 pruebas unitarias, 340 pruebas de seguridad a nivel de filas contra un Postgres real, 5 de colas contra un RabbitMQ real y 32 pruebas de punta a punta en el navegador. Todo corre en GitHub Actions en cada cambio: búsqueda de secretos, lint, tipos, todas las pruebas, la compilación y la verificación de que las páginas se generan en cada petición.
>
> Una práctica que seguimos: cada control de seguridad nuevo lo rompimos a propósito para ver fallar su prueba, y después lo restauramos. Así sabemos que la prueba de verdad protege algo.

## 11. Problemas y decisiones · 1 min

Elegir dos o tres filas; no hace falta leer todas.

> Esta tabla muestra problemas reales que encontramos al probar. El asistente decía «Invocando la función…» y no agendaba nada: lo resolvimos con la salida estructurada. Negaba franjas que estaban libres y llegó a proponer una cita en 2022: ahora el código saca el día y la hora del mensaje y reserva la franja real. Y el registro fallaba con la app en contenedor porque no se veía la IP real del cliente: lo arreglamos con un proxy nginx.

## 12. Cierre · 30 s

> En resumen: los seis requisitos están cumplidos y verificados, y las reglas de negocio de la Entrega 1 siguen intactas. Todo el trabajo está fusionado en `main`. Para probarlo basta `npm run portal:arriba` y abrir localhost:3000. ¿Preguntas?


---

## Demo en vivo (opcional, unos 2 min, durante la diapositiva 6)

1. Con `npm run portal:arriba` ya levantado, entrar como comprador y abrir una propiedad publicada.
2. Escribir «Hola, quiero visitarla. ¿Puedo ir el lunes en la mañana?» y esperar la respuesta, que llega sola por WebSocket.
3. Responder «el lunes a las 9».
4. Entrar como vendedor: el menú «Visitas» muestra el contador; confirmar la visita.
5. Volver al comprador: la visita aparece confirmada en Mi cuenta.

Ensayarla antes: la IA tarda hasta 30 segundos por respuesta. Si algo falla, seguir con las diapositivas.

## Preguntas probables

- **¿Por qué un modelo local y no uno en la nube?** Era un requisito. Además, los mensajes del comprador no salen del equipo y no hay costo por uso.
- **¿Qué pasa si se cae Ollama?** La tarea se reintenta en RabbitMQ; si sigue fallando, el comprador recibe una respuesta de respaldo y el vendedor igual ve la solicitud.
- **¿Cómo evitan que la IA invente datos?** Los horarios y la reserva los decide el código, no el modelo, y la salvaguarda bloquea enlaces y precios que no estén en la base.
- **¿Por qué RLS si ya se valida en el servidor?** Es una segunda capa: aunque una consulta olvide filtrar, Postgres no entrega filas ajenas.
- **¿Por qué el bucket es privado?** Las fotos de una propiedad en borrador o rechazada no deben verse; con URL firmada solo se sirven las publicadas.
