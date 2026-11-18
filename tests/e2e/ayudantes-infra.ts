import { createConnection } from 'node:net'
import { connect } from 'amqplib'
import { DeleteObjectsCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3'
// Carga .env.local (mismo criterio que las pruebas de RLS).
import '../rls/ayudantes'

/**
 * Infraestructura que necesitan los E2E de las fases nuevas.
 *
 * Fotos: van a Cloudflare R2 con el SDK de S3 directo. src/lib/almacenamiento
 * importa 'server-only', que fuera de Next lanza. Sin las variables R2_* no se
 * sube nada: publicar solo exige la FILA de imagenes_propiedad, no el archivo,
 * y las pruebas que necesitan ver la foto se saltan con r2Configurado().
 */

export function r2Configurado(): boolean {
  return ['R2_ACCOUNT_ID', 'R2_ACCESS_KEY_ID', 'R2_SECRET_ACCESS_KEY', 'R2_BUCKET'].every((v) => process.env[v]?.trim())
}

function clienteR2(): S3Client {
  return new S3Client({
    region: 'auto',
    endpoint: process.env.R2_ENDPOINT?.trim() || `https://${process.env.R2_ACCOUNT_ID}.r2.cloudflarestorage.com`,
    forcePathStyle: true,
    requestChecksumCalculation: 'WHEN_REQUIRED',
    responseChecksumValidation: 'WHEN_REQUIRED',
    credentials: { accessKeyId: process.env.R2_ACCESS_KEY_ID!, secretAccessKey: process.env.R2_SECRET_ACCESS_KEY! },
  })
}

export async function subirFotoPrueba(ruta: string, bytes: Uint8Array): Promise<void> {
  if (!r2Configurado()) return
  await clienteR2().send(new PutObjectCommand({
    Bucket: process.env.R2_BUCKET, Key: ruta, Body: bytes, ContentType: 'image/webp',
  }))
}

export async function borrarFotoPrueba(ruta: string): Promise<void> {
  if (!r2Configurado() || !ruta) return
  await clienteR2().send(new DeleteObjectsCommand({
    Bucket: process.env.R2_BUCKET, Delete: { Objects: [{ Key: ruta }], Quiet: true },
  })).catch(() => undefined)
}

function puertoAbierto(puerto: number): Promise<boolean> {
  return new Promise((resolver) => {
    const socket = createConnection({ host: '127.0.0.1', port: puerto })
    socket.once('connect', () => { socket.destroy(); resolver(true) })
    socket.once('error', () => resolver(false))
  })
}

/**
 * El recorrido de un lead pasa por RabbitMQ (worker de lead.atender) y por el
 * servidor WebSocket. Sin ellos la prueba esperaría hasta agotar el tiempo; se
 * falla al principio con instrucciones.
 */
export async function exigirWorkersYTiempoReal(): Promise<void> {
  const url = process.env.RABBITMQ_URL
  if (!url) throw new Error('Falta RABBITMQ_URL en .env.local (npm run entorno:generar)')
  const modelo = await connect(url)
  try {
    const canal = await modelo.createChannel()
    const { consumerCount } = await canal.checkQueue('portal.lead.atender')
    if (consumerCount === 0) throw new Error('No hay workers escuchando: arranca `npm run workers` antes de esta prueba')
  } finally {
    await modelo.close()
  }
  const puerto = Number(process.env.TIEMPO_REAL_PUERTO ?? 56380)
  if (!(await puertoAbierto(puerto))) {
    throw new Error(`El servidor de tiempo real no escucha en ${puerto}: arranca \`npm run tiempo-real\``)
  }
}
