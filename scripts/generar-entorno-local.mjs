// Genera los secretos del entorno 100% local y escribe dos archivos ignorados por git:
//   .env.docker  -> variables que lee docker-compose (contraseña de Postgres, secreto JWT)
//   .env.local   -> variables que lee Next.js (URL local, claves anon/service_role firmadas)
//
// No sobrescribe archivos existentes: para regenerar, bórralos primero
// (y luego `npm run infra:reiniciar`, porque la contraseña queda guardada en el volumen de la BD).
// Si ya existen, solo les agrega las variables de las fases nuevas que les falten
// (RabbitMQ, SMTP local), sin tocar las que ya están.
// Nunca imprime los secretos.
import { createHmac, randomBytes } from 'node:crypto'
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs'

const API_URL = 'http://127.0.0.1:56321'
const SITIO_URL = 'http://127.0.0.1:3000'
const EXPIRACION_JWT_SEGUNDOS = 3600
const DIEZ_ANIOS_SEGUNDOS = 10 * 365 * 24 * 3600

const base64url = (entrada) => Buffer.from(entrada).toString('base64url')

function firmarJwt(carga, secreto) {
  const cabecera = base64url(JSON.stringify({ alg: 'HS256', typ: 'JWT' }))
  const cuerpo = base64url(JSON.stringify(carga))
  const firma = createHmac('sha256', secreto).update(`${cabecera}.${cuerpo}`).digest('base64url')
  return `${cabecera}.${cuerpo}.${firma}`
}

function claveDeRol(rol, secreto) {
  const ahora = Math.floor(Date.now() / 1000)
  return firmarJwt({ role: rol, iss: 'supabase', iat: ahora, exp: ahora + DIEZ_ANIOS_SEGUNDOS }, secreto)
}

function escribirSiNoExiste(ruta, contenido) {
  if (existsSync(ruta)) {
    console.log(`${ruta} ya existe: no se toca.`)
    return false
  }
  writeFileSync(ruta, contenido, { encoding: 'utf8', mode: 0o600 })
  console.log(`${ruta} creado.`)
  return true
}

if (existsSync('.env.docker') !== existsSync('.env.local')) {
  console.error(
    'Solo existe uno de .env.docker y .env.local. Bórralos ambos para regenerar: ' +
      'sus secretos deben coincidir.',
  )
  process.exit(1)
}

function leerVariables(ruta) {
  if (!existsSync(ruta)) return new Map()
  const pares = readFileSync(ruta, 'utf8')
    .split(/\r?\n/)
    .filter((linea) => /^[A-Z0-9_]+=/.test(linea))
    .map((linea) => [linea.slice(0, linea.indexOf('=')), linea.slice(linea.indexOf('=') + 1)])
  return new Map(pares)
}

/** Agrega al final de `ruta` las variables que no tenga. Devuelve sus nombres. */
function completar(ruta, variables) {
  const existentes = leerVariables(ruta)
  const faltan = variables.filter(([nombre]) => !existentes.has(nombre))
  if (faltan.length === 0) return []
  const bloque = ['', '# Agregado por scripts/generar-entorno-local.mjs (fases nuevas).',
    ...faltan.map(([nombre, valor]) => `${nombre}=${valor}`), ''].join('\n')
  appendFileSync(ruta, bloque, 'utf8')
  return faltan.map(([nombre]) => nombre)
}

const contrasenaPostgres = randomBytes(24).toString('hex')
const secretoJwt = randomBytes(48).toString('hex')

escribirSiNoExiste(
  '.env.docker',
  [
    '# Generado por scripts/generar-entorno-local.mjs. No subir a git.',
    `POSTGRES_PASSWORD=${contrasenaPostgres}`,
    `JWT_SECRET=${secretoJwt}`,
    `JWT_EXPIRY=${EXPIRACION_JWT_SEGUNDOS}`,
    `API_EXTERNAL_URL=${API_URL}`,
    `SITE_URL=${SITIO_URL}`,
    'SEMBRAR=true',
    '',
  ].join('\n'),
)

escribirSiNoExiste(
  '.env.local',
  [
    '# Generado por scripts/generar-entorno-local.mjs. Entorno 100% local. No subir a git.',
    `NEXT_PUBLIC_SUPABASE_URL=${API_URL}`,
    `NEXT_PUBLIC_SUPABASE_ANON_KEY=${claveDeRol('anon', secretoJwt)}`,
    `SUPABASE_SERVICE_ROLE_KEY=${claveDeRol('service_role', secretoJwt)}`,
    `SUPABASE_DB_URL=postgresql://postgres:${contrasenaPostgres}@127.0.0.1:56322/postgres`,
    'APP_ENTORNO=local',
    `NEXT_PUBLIC_APP_URL=${SITIO_URL}`,
    `CRON_SECRET=${randomBytes(32).toString('hex')}`,
    '# Turnstile, Resend y Google Maps quedan vacíos: la app los desactiva en local.',
    'TURNSTILE_SITE_KEY=',
    'TURNSTILE_SECRET_KEY=',
    'IP_CABECERA_CONFIABLE=',
    'RESEND_API_KEY=',
    'RESEND_FROM=',
    'GOOGLE_MAPS_API_KEY=',
    'GOOGLE_MAPS_SIGNING_SECRET=',
    '',
  ].join('\n'),
)

// Fase 2 (RabbitMQ y correo local). La contraseña del broker sale de .env.docker si
// ya estaba, para que las dos copias coincidan.
const contrasenaRabbit = leerVariables('.env.docker').get('RABBITMQ_PASSWORD') || randomBytes(24).toString('hex')
const agregadasDocker = completar('.env.docker', [['RABBITMQ_PASSWORD', contrasenaRabbit]])
const agregadasLocal = completar('.env.local', [
  ['RABBITMQ_URL', `amqp://portal:${contrasenaRabbit}@127.0.0.1:56372`],
  ['SMTP_HOST', '127.0.0.1'],
  ['SMTP_PORT', '56325'],
  ['CORREO_REMITENTE', 'Portal Inmobiliario <no-responder@portal.local>'],
  // Fase 3: IA local.
  ['OLLAMA_URL', 'http://127.0.0.1:56334'],
  ['OLLAMA_MODELO_CHAT', 'qwen2.5:7b'],
  ['OLLAMA_MODELO_EMBEDDINGS', 'bge-m3'],
  // Fase 4: WebSocket de tiempo real.
  ['TIEMPO_REAL_SECRETO', randomBytes(32).toString('hex')],
  ['TIEMPO_REAL_PUERTO', '56380'],
  ['NEXT_PUBLIC_TIEMPO_REAL_URL', 'ws://127.0.0.1:56380'],
])
for (const [ruta, nombres] of [['.env.docker', agregadasDocker], ['.env.local', agregadasLocal]]) {
  if (nombres.length > 0) console.log(`${ruta}: agregadas ${nombres.join(', ')}.`)
}
