# IA local y RAG (Ollama + pgvector)

El asistente de cada propiedad y el buscador del catálogo usan modelos que
corren en la máquina, servidos por Ollama en docker-compose. No se llama a
OpenAI ni a Gemini: ninguna conversación sale del equipo.

| Pieza | Qué es |
|---|---|
| `qwen2.5:7b` | modelo de chat del asistente, con herramientas (agendar, calificar) |
| `bge-m3` | modelo de embeddings multilingüe, 1024 dimensiones |
| pgvector 0.8 | índices HNSW por coseno en Postgres |

## Puesta en marcha

```bash
npm run infra:arriba      # levanta ollama (usa la GPU NVIDIA si la hay)
npm run ia:modelos        # descarga los dos modelos (~6 GB, una sola vez)
npm run workers           # procesa la cola propiedad.indexar
npm run ia:indexar        # carga la base de conocimiento y encola todas las publicadas
```

Sin GPU NVIDIA, borra el bloque `gpus: all` del servicio `ollama`: corre en CPU,
mucho más lento.

## Los dos índices

- **`propiedades_embeddings`**: un vector por propiedad publicada, a partir de
  título, tipo, operación, barrio, rasgos y descripción (sin el precio: ese se
  filtra exacto). Lo escribe el worker de `propiedad.indexar`, que se encola al
  editar o cambiar el estado de una propiedad. Compara una huella del texto y no
  recalcula si no cambió; si la propiedad dejó de estar publicada, la retira.
- **`conocimiento_fragmentos`**: las políticas del portal escritas en
  `docs/conocimiento/*.md`, partidas por secciones `##`. Para cambiarlas, edita
  esos archivos y corre `npm run ia:indexar`.

Las dos tablas tienen RLS sin políticas y ningún privilegio para `anon` ni
`authenticated`. La lectura pública pasa por `buscar_propiedades_semanticas()`
(solo ids y similitud de propiedades **publicadas**), `buscar_propiedades_parecidas()`
(lo mismo, pero parecidas a otra propiedad publicada, usando su vector guardado)
y `buscar_conocimiento()` (texto de los fragmentos). Ninguna devuelve el vector.

## Dónde se usa

1. **Asistente (RAG):** con cada mensaje del comprador, `recuperarContexto()`
   trae hasta 3 fragmentos de conocimiento parecidos al mensaje y hasta 3
   propiedades parecidas a **la propiedad** (no a la pregunta: "¿hay algo más
   barato?" no se parece a ninguna ficha), de la misma operación. Si no hay
   alternativas, el prompt lo dice explícitamente ("NINGUNA disponible"). Antes
   de guardar la respuesta, `src/lib/ia/salvaguarda.ts` comprueba que cada enlace
   y cada precio salga de la ficha, de la lista real o del mensaje del comprador;
   si no, la cambia por una respuesta segura. El modelo local (qwen2.5:7b)
   inventaba propiedades con enlaces falsos aunque el prompt lo prohibiera. Se agregan al prompt como "contexto recuperado", marcado
   como datos y no como instrucciones. Los títulos de otras propiedades los
   escriben otros vendedores, así que van saneados en una sola línea.
2. **Buscador:** el texto libre del catálogo ("apartamento iluminado cerca de la
   universidad") se busca por similitud y los resultados se ordenan por
   parecido, combinados con los demás filtros exactos.

Si Ollama no responde, el asistente usa su respuesta fija y el buscador vuelve a
la búsqueda por palabras: nada se cae.

## Pruebas

- `tests/rls/rag-pgvector.test.ts`: acceso a las tablas y a las funciones, y que
  un borrador o una propiedad despublicada nunca salgan en la búsqueda.
- Unitarias de fragmentación, prompt, recuperación, cliente y catálogo en
  `tests/unit/`.
