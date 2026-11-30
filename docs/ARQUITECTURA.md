# Arquitectura del portal (proyecto Uninorte)

Todo corre en la máquina local, salvo el almacenamiento de fotos (Cloudflare R2).
Este documento recoge cuatro vistas del sistema: arquitectura, componentes, flujo
de datos y despliegue. Los detalles de cada pieza están en:

- [COLAS.md](COLAS.md): RabbitMQ y los workers.
- [RAG.md](RAG.md): Ollama, pgvector y la recuperación de contexto.
- [TIEMPO-REAL.md](TIEMPO-REAL.md): el WebSocket.
- [R2.md](R2.md): las fotos en Cloudflare R2.

## 1. Arquitectura general

Quién habla con quién. Las flechas punteadas son asíncronas (colas y eventos).

```mermaid
flowchart LR
    nav["Navegador<br/>(comprador, vendedor, admin)"]

    subgraph app["Aplicación Next.js 16 · :3000"]
        proxy["proxy.ts<br/>CSP con nonce · sesión"]
        rsc["Páginas RSC y<br/>server actions"]
        rutas["Rutas: /imagen/[id]<br/>/api/tiempo-real/ticket<br/>/api/cron/*"]
    end

    subgraph supa["Supabase autoalojado"]
        gw["gateway nginx · :56321"]
        gotrue["GoTrue<br/>auth · MFA · hook de rol"]
        rest["PostgREST"]
        pg[("Postgres 17<br/>RLS · pgvector")]
    end

    mq{{"RabbitMQ<br/>portal.tareas · portal.eventos"}}
    workers["Workers<br/>npm run workers"]
    prog["Programador<br/>npm run programador"]
    ws["Servidor WebSocket<br/>:56380"]
    ollama["Ollama · GPU<br/>qwen2.5:7b · bge-m3"]
    correo["Mailpit<br/>SMTP · bandeja"]
    r2[("Cloudflare R2<br/>bucket privado")]

    nav -- HTTPS --> proxy --> rsc
    proxy --> rutas
    rsc -- "supabase-js<br/>(sesión del usuario)" --> gw
    rutas --> gw
    gw --> gotrue & rest
    gotrue --> pg
    rest --> pg
    gotrue -- SMTP --> correo

    rsc -. "tareas" .-> mq
    rsc -. "eventos" .-> mq
    prog -. "tareas diarias" .-> mq
    mq -. "consume" .-> workers
    workers -- "service_role" --> gw
    workers --> ollama
    workers -- SMTP --> correo
    workers -. "eventos" .-> mq
    mq -. "eventos" .-> ws
    ws <-- "WebSocket<br/>ticket JWT · ping/pong" --> nav

    rsc -- "chat · embeddings" --> ollama
    rsc -- "S3: Put/Delete" --> r2
    rutas -- "firma URL" --> r2
    nav -- "GET con URL firmada" --> r2
```

Decisiones que se leen en el diagrama:

- **El navegador nunca habla con Postgres ni con RabbitMQ.** Todo pasa por Next,
  que verifica la sesión en el servidor. La única conexión directa es el
  WebSocket, y no trae datos: solo avisa de que algo cambió.
- **RLS es la última barrera.** Las consultas de usuario van con su sesión. Solo
  los workers y las tareas del sistema usan `service_role`.
- **Lo lento sale de la petición.** La IA, los correos y el indexado van por
  RabbitMQ. Si el broker no está, las acciones lo hacen en línea.

## 2. Componentes

Cómo está organizado el código y qué depende de qué.

```mermaid
flowchart TB
    subgraph ui["Interfaz (src/app, src/components)"]
        paginas["Páginas: catálogo, ficha,<br/>mi-cuenta, chat, panel"]
        acciones["Server actions:<br/>leads, citas, propiedades,<br/>imágenes, chat IA"]
        enVivo["RefrescoEnVivo +<br/>useEventosEnVivo"]
    end

    subgraph dominio["Lógica de servidor (src/lib)"]
        colas["colas/<br/>contratos · topologia · publicador<br/>consumidor · manejadores · programa<br/>idempotencia"]
        ia["ia/<br/>cliente (Ollama) · prompts<br/>despachador · agendamiento · límites"]
        rag["rag/<br/>fragmentar · indexar<br/>contexto · solicitar"]
        tr["tiempo-real/<br/>eventos · ticket · servidor"]
        alm["almacenamiento/<br/>AlmacenObjetos · r2 · memoria"]
        cat["catalogo/<br/>filtros · consultas · semantica"]
        correoMod["correo/enviar<br/>SMTP o Resend"]
        seg["seguridad/<br/>cabeceras · secreto-cron"]
        sb["supabase/<br/>cliente-servidor · cliente-admin"]
    end

    subgraph procesos["Procesos (scripts/)"]
        pw["workers.ts"]
        pp["programador.ts"]
        pws["servidor-tiempo-real.ts"]
        pidx["indexar-ia.ts"]
    end

    paginas --> cat & sb
    paginas --> enVivo
    acciones --> colas & alm & sb
    acciones --> rag
    enVivo -. "ws" .-> tr

    pw --> colas
    colas --> ia & rag & correoMod
    ia --> rag
    ia --> sb
    rag --> sb
    cat --> rag
    pp --> colas
    pws --> tr & colas
    pidx --> rag & colas
    tr --> seg
```

| Componente | Responsabilidad | Contrato |
|---|---|---|
| `colas/` | Publicar y consumir tareas con reintentos, DLQ e idempotencia | esquemas zod por tarea |
| `ia/` | Inferencia local, prompt del asistente, límites de abuso | API compatible con OpenAI de Ollama |
| `rag/` | Indexar propiedades y conocimiento; recuperar contexto | `buscar_*` (SECURITY DEFINER) |
| `tiempo-real/` | Ticket, servidor WebSocket, eventos | `esquemaEvento`, `esquemaMensajeCliente` |
| `almacenamiento/` | Fotos en R2 detrás de una interfaz | `AlmacenObjetos` |

## 3. Flujo de datos

### 3.1 Un comprador contacta y el chat se llena solo

El recorrido más largo: atraviesa cola, IA con RAG y tiempo real.

```mermaid
sequenceDiagram
    autonumber
    actor C as Comprador
    participant N as Next (server action)
    participant DB as Postgres (RLS)
    participant MQ as RabbitMQ
    participant W as Worker
    participant O as Ollama
    participant WS as Servidor WebSocket

    C->>N: "Agendar visita" (formulario)
    N->>DB: rpc crear_lead (sesión del comprador)
    DB-->>N: leadId
    N->>MQ: publica lead.atender {leadId}
    N-->>C: redirige a /mi-cuenta/chat/{leadId}
    C->>N: GET /api/tiempo-real/ticket
    N-->>C: JWT 60 s
    C->>WS: WebSocket ['portal.v1', ticket]
    WS-->>C: conexión aceptada (Origin y ticket válidos)

    MQ->>W: entrega lead.atender
    W->>DB: ¿ya procesada? (tareas_procesadas)
    W->>DB: crea conversación y mensaje del comprador
    W->>O: embedding del mensaje (bge-m3)
    W->>DB: buscar_conocimiento + buscar_propiedades_semanticas
    W->>O: chat con ficha + contexto recuperado (qwen2.5:7b)
    O-->>W: respuesta / herramienta
    W->>DB: guarda respuesta del asistente y auditoría
    W->>MQ: evento conversacion.actualizada {leadId} → [comprador, vendedor]
    W->>DB: marca tarea procesada
    W-->>MQ: ack

    MQ->>WS: evento
    WS-->>C: {tipo, datos} (sin destinatarios)
    C->>N: router.refresh()
    N->>DB: lee la conversación con la sesión (RLS)
    N-->>C: chat con la respuesta
```

### 3.2 Reintentos y cola de muertos

```mermaid
flowchart LR
    pub["Publicador"] --> ex["portal.tareas<br/>(direct)"]
    ex --> q["portal.&lt;tarea&gt;"]
    q --> w{"Worker"}
    w -- "ok" --> ack["ack + tareas_procesadas"]
    w -- "duplicada" --> ack2["ack sin repetir"]
    w -- "falla, intento &lt; 4" --> rx["portal.reintentos"]
    rx --> rq["portal.&lt;tarea&gt;.reintento<br/>expiration 5 s / 30 s / 2 min"]
    rq -- "al vencer (dead-letter)" --> ex
    w -- "contrato inválido,<br/>ErrorPermanente o<br/>4 intentos" --> dlx["portal.muertos<br/>x-portal-motivo"]
```

### 3.3 Fotos: subida y lectura

```mermaid
sequenceDiagram
    autonumber
    actor V as Vendedor
    actor P as Visitante
    participant N as Next
    participant DB as Postgres (RLS)
    participant R2 as Cloudflare R2

    V->>N: subirImagen (archivo)
    N->>DB: ¿la propiedad es suya? (filtro vendedor_id)
    N->>N: sharp → WebP sin EXIF ni GPS
    N->>R2: PutObject (credenciales del servidor)
    N->>DB: inserta imagenes_propiedad (RLS)
    alt la fila no entra
        N->>R2: DeleteObjects (sin huérfanos)
    end

    P->>N: GET /imagen/{id}
    N->>DB: ¿fila de una propiedad publicada? (anónimo)
    N->>R2: HeadObject + firma GET 600 s
    N-->>P: 307 a la URL firmada
    P->>R2: GET firmado
```

### 3.4 Indexado y búsqueda semántica

```mermaid
flowchart LR
    ed["Vendedor edita o<br/>publica/pausa"] --> sol["solicitarIndexado"]
    sol -. "propiedad.indexar" .-> mq{{"RabbitMQ"}}
    mq -.-> w["Worker"]
    w --> h{"¿publicada y<br/>texto cambió?"}
    h -- "no publicada" --> del["borra embedding"]
    h -- "misma huella" --> nada["no hace nada"]
    h -- "sí" --> emb["Ollama bge-m3"] --> up[("propiedades_embeddings")]

    q["Buscador: texto libre"] --> e2["Ollama bge-m3"]
    e2 --> f["buscar_propiedades_semanticas<br/>solo publicadas"]
    up --> f
    f --> filtros["filtros exactos del catálogo<br/>y orden por similitud"]
    q -. "Ollama caído" .-> ilike["búsqueda por palabras (ILIKE)"]
```

## 4. Despliegue

Una sola máquina Windows. Docker Desktop (sobre WSL2) corre todo con
`npm run portal:arriba` (perfil `completo` de `docker-compose.yml`), y la GPU llega
a Ollama. Todos los puertos escuchan solo en `127.0.0.1`.

La app, los workers, el programador, el servidor WebSocket y el indexador comparten
una imagen (`Dockerfile`). Dentro de esos contenedores, `infra/app/arrancar.sh`
reenvía los puertos de `127.0.0.1` a cada servicio, así que `.env.local` sirve igual
dentro y fuera de Docker, y la URL de Supabase es la misma para el navegador y el
servidor. Delante de la app va un nginx (`web`) que escribe la IP real del cliente
en `X-Ip-Cliente`; el límite de intentos por IP la necesita en producción.

Para desarrollar, `npm run infra:arriba` levanta solo la infraestructura, y la app
y los procesos se corren en el host (`npm run dev`, `npm run workers`, etc.).

```mermaid
flowchart TB
    subgraph host["Equipo Windows 11 · 127.0.0.1"]
        subgraph docker["Docker Desktop (WSL2) · proyecto portal-uninorte"]
            web["web nginx:1.27<br/>:3000 → 80"]
            next["app · next start"]
            wk["workers"]
            pg2["programador"]
            wsp["tiempo-real · :56380"]
            idx["ia-modelos + ia-indexar (una vez)"]
            gw["gateway nginx:1.27<br/>:56321 → 80"]
            auth["gotrue v2.197.0"]
            rest["postgrest v14.18"]
            db[("postgres 17.6<br/>:56322 → 5432<br/>vol. datos-db")]
            mig["migrador (una vez)"]
            mq["rabbitmq 4.2.1<br/>:56372 AMQP · :56373 consola<br/>vol. datos-rabbitmq"]
            ol["ollama 0.40.13<br/>:56334 → 11434<br/>vol. datos-ollama"]
            mp["mailpit v1.27<br/>:56324 web · :56325 SMTP"]
        end

        gpu[["GPU NVIDIA RTX 5050<br/>8 GB"]]
    end

    nube[("Cloudflare R2<br/>portal-uninorte-fotos")]

    web --> next
    next --> gw & mq & ol
    wk --> gw & mq & ol & mp
    idx --> ol & gw & mq
    pg2 --> mq
    wsp --> mq
    gw --> auth & rest
    auth & rest --> db
    mig --> db
    auth --> mp
    ol --- gpu
    next -- HTTPS --> nube
```

| Puerto | Servicio | Uso |
|---|---|---|
| 3000 | Next.js | la aplicación |
| 56321 | gateway | `/auth/v1` (GoTrue) y `/rest/v1` (PostgREST) |
| 56322 | Postgres | migraciones y pruebas de RLS |
| 56324 / 56325 | Mailpit | bandeja web / SMTP |
| 56334 | Ollama | chat y embeddings |
| 56372 / 56373 | RabbitMQ | AMQP / consola |
| 56380 | WebSocket | tiempo real |

Orden de arranque:

```bash
npm run entorno:generar   # una vez: secretos en .env.docker y .env.local
npm run infra:arriba      # contenedores (el migrador aplica las migraciones)
npm run ia:modelos        # una vez: modelos de Ollama
npm run workers           # en otra terminal
npm run tiempo-real       # en otra terminal
npm run programador       # opcional: tareas diarias
npm run dev
npm run ia:indexar        # una vez, con los workers arriba
```

## Pruebas

| Comando | Qué necesita | Qué cubre |
|---|---|---|
| `npm run test:unit` | nada | lógica, contratos, servidor WebSocket real en un puerto libre |
| `npm run test:rls` | `infra:arriba` | RLS, privilegios, funciones y pgvector contra Postgres real |
| `npm run test:colas` | `infra:arriba`, **sin** workers | RabbitMQ real: entrega, idempotencia, reintentos y DLQ |
| `npm run test:e2e` | `infra:arriba`, `workers`, `tiempo-real` | recorridos en el navegador, incluido lead → IA → chat en vivo |

Sin R2 configurado, los E2E que necesitan ver o subir una foto de verdad se saltan
y lo dicen en el reporte. El resto corre igual.

Arranque desde cero comprobado en un proyecto de Compose aislado
(`-p portal-uninorte-limpio`, con sus propios volúmenes): las 71 migraciones y
el seed se aplican solos, y las suites de RLS y de colas pasan completas.

### En la CI de GitHub

`.github/workflows/ci.yml` levanta la misma infraestructura con
`docker compose`, salvo `ollama`: los runners no tienen GPU y bajar ~6 GB de
modelos en cada ejecución la haría lenta y frágil. En su lugar corre
`scripts/ollama-falso.mjs` en el mismo puerto, con la misma API, respuestas
fijas y embeddings deterministas (palabras compartidas implican vectores
parecidos). Así la CI comprueba la **integración**: colas, worker, RAG,
WebSocket y navegador. La calidad del modelo se comprueba en local con Ollama
real.

Las pruebas de fotos con R2 se activan en la CI si el repositorio tiene los
secretos `R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY` y `R2_BUCKET`.
Sin ellos, esas pruebas se saltan y lo dicen en el reporte.
