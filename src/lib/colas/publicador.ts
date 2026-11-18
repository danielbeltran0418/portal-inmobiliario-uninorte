import 'server-only'
import { randomUUID } from 'node:crypto'
import { connect, type ChannelModel, type ConfirmChannel } from 'amqplib'
import { crearSobre, type DatosTarea, type NombreTarea } from './contratos'
import { EXCHANGE_EVENTOS, EXCHANGE_TAREAS, declararTopologia } from './topologia'
import { esquemaEvento, type Evento } from '@/lib/tiempo-real/eventos'

/**
 * Publica tareas en RabbitMQ desde el servidor de Next.
 *
 * Una sola conexión por proceso, guardada en globalThis para que la recarga en
 * caliente de `next dev` no abra una nueva en cada cambio. Si el broker cierra
 * la conexión, la siguiente publicación abre otra.
 */

/** Tiempo máximo para conectar o para que el broker confirme una publicación. */
const ESPERA_MAXIMA_MS = 3_000

export class ErrorCola extends Error {
  constructor(
    readonly codigo: 'SIN_CONFIGURAR' | 'FALLO',
    mensaje: string,
    opciones?: { cause?: unknown },
  ) {
    super(mensaje, opciones)
    this.name = 'ErrorCola'
  }
}

interface Conexion { modelo: ChannelModel; canal: ConfirmChannel }

const CLAVE_GLOBAL = Symbol.for('portal.colas.publicador')
type Global = typeof globalThis & { [CLAVE_GLOBAL]?: Promise<Conexion> | null }
const global_ = globalThis as Global

function conTiempoLimite<T>(promesa: Promise<T>, que: string): Promise<T> {
  let temporizador: NodeJS.Timeout | undefined
  const limite = new Promise<never>((_, rechazar) => {
    temporizador = setTimeout(() => rechazar(new ErrorCola('FALLO', `Tiempo agotado: ${que}`)), ESPERA_MAXIMA_MS)
  })
  return Promise.race([promesa, limite]).finally(() => clearTimeout(temporizador))
}

async function abrir(): Promise<Conexion> {
  const url = process.env.RABBITMQ_URL?.trim()
  if (!url) throw new ErrorCola('SIN_CONFIGURAR', 'Falta la variable de entorno RABBITMQ_URL')

  // Si el tiempo se agota, la conexión puede llegar igual más tarde: se cierra
  // al llegar para no dejarla huérfana.
  const conectando = connect(url)
  let modelo: ChannelModel
  try {
    modelo = await conTiempoLimite(conectando, 'conectar con RabbitMQ')
  } catch (error) {
    conectando.then((m) => m.close()).catch(() => undefined)
    throw error
  }
  const olvidar = () => { global_[CLAVE_GLOBAL] = null }
  // Sin un listener de 'error', un fallo de red tumbaría el proceso de Next.
  modelo.on('error', olvidar)
  modelo.on('close', olvidar)

  try {
    const canal = await modelo.createConfirmChannel()
    canal.on('error', olvidar)
    canal.on('close', olvidar)
    await declararTopologia(canal)
    return { modelo, canal }
  } catch (error) {
    // Conectó pero no pudo preparar el canal: cerrar, o cada reintento dejaría
    // una conexión AMQP abierta.
    await modelo.close().catch(() => undefined)
    throw error
  }
}

function obtenerConexion(): Promise<Conexion> {
  if (!global_[CLAVE_GLOBAL]) {
    const promesa = abrir()
    // Un intento fallido no queda cacheado: el siguiente vuelve a probar.
    promesa.catch(() => { if (global_[CLAVE_GLOBAL] === promesa) global_[CLAVE_GLOBAL] = null })
    global_[CLAVE_GLOBAL] = promesa
  }
  return global_[CLAVE_GLOBAL]!
}

/**
 * Valida los datos contra el contrato, publica y espera la confirmación del
 * broker. Devuelve el id del sobre. Lanza ErrorCola si no pudo.
 */
export async function publicarTarea<T extends NombreTarea>(
  tarea: T,
  datos: DatosTarea<T>,
  opciones: { id?: string } = {},
): Promise<string> {
  const sobre = crearSobre(tarea, datos, opciones.id ?? randomUUID())
  try {
    const { canal } = await obtenerConexion()
    await conTiempoLimite(
      new Promise<void>((resolver, rechazar) => {
        canal.publish(EXCHANGE_TAREAS, tarea, Buffer.from(JSON.stringify(sobre)), {
          persistent: true,
          contentType: 'application/json',
          messageId: sobre.id,
          type: tarea,
          timestamp: Math.floor(Date.now() / 1000),
        }, (error) => (error ? rechazar(error) : resolver()))
      }),
      'confirmación del broker',
    )
  } catch (error) {
    if (error instanceof ErrorCola) throw error
    throw new ErrorCola('FALLO', `No se pudo publicar la tarea ${tarea}`, { cause: error })
  }
  return sobre.id
}

/**
 * Encola la tarea; si el broker no está disponible, la ejecuta en línea con
 * `respaldo` para que el usuario no pierda el resultado. El aviso del log lleva
 * solo el nombre de la tarea, nunca sus datos.
 */
export async function encolarOEjecutar<T extends NombreTarea>(
  tarea: T,
  datos: DatosTarea<T>,
  respaldo: () => Promise<unknown>,
): Promise<'encolada' | 'en_linea'> {
  try {
    await publicarTarea(tarea, datos)
    return 'encolada'
  } catch (error) {
    console.warn(`[colas] No se pudo encolar ${tarea} (${error instanceof ErrorCola ? error.codigo : 'FALLO'}); se ejecuta en línea.`)
    await respaldo()
    return 'en_linea'
  }
}

/**
 * Publica un evento en tiempo real (portal.eventos). NUNCA lanza: un aviso que
 * no llega solo significa que la pantalla del usuario no se refresca sola; el
 * dato ya está guardado. No persistente y sin esperar al worker.
 */
export async function publicarEvento(evento: Evento): Promise<boolean> {
  const validado = esquemaEvento.safeParse(evento)
  if (!validado.success) {
    console.warn(`[eventos] Evento inválido descartado (${evento?.tipo ?? 'sin tipo'}).`)
    return false
  }
  try {
    const { canal } = await obtenerConexion()
    await conTiempoLimite(
      new Promise<void>((resolver, rechazar) => {
        canal.publish(EXCHANGE_EVENTOS, validado.data.tipo, Buffer.from(JSON.stringify(validado.data)), {
          persistent: false,
          contentType: 'application/json',
          type: validado.data.tipo,
        }, (error) => (error ? rechazar(error) : resolver()))
      }),
      'confirmación del broker',
    )
    return true
  } catch {
    console.warn(`[eventos] No se pudo publicar ${validado.data.tipo}.`)
    return false
  }
}

/** Solo para pruebas y para cerrar el proceso limpiamente. */
export async function cerrarPublicador(): Promise<void> {
  const actual = global_[CLAVE_GLOBAL]
  global_[CLAVE_GLOBAL] = null
  if (!actual) return
  try {
    const { modelo } = await actual
    await modelo.close()
  } catch {
    // ya estaba cerrada
  }
}
