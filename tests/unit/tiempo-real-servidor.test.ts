import { describe, it, expect, vi, afterEach } from 'vitest'
import { randomUUID } from 'node:crypto'
import WebSocket from 'ws'

vi.mock('server-only', () => ({}))

const { crearServidorTiempoReal } = await import('@/lib/tiempo-real/servidor')
const { emitirTicket } = await import('@/lib/tiempo-real/ticket')
const { SUBPROTOCOLO } = await import('@/lib/tiempo-real/eventos')
type Servidor = Awaited<ReturnType<typeof crearServidorTiempoReal>>

// El servidor WebSocket real, en un puerto libre, con clientes `ws` reales.

const SECRETO = 's'.repeat(48)
const ORIGEN = 'http://127.0.0.1:3000'
let servidor: Servidor | null = null
const abiertos: WebSocket[] = []

async function levantar(extra: Partial<Parameters<typeof crearServidorTiempoReal>[0]> = {}) {
  servidor = await crearServidorTiempoReal({ puerto: 0, secreto: SECRETO, origenesPermitidos: [ORIGEN], ...extra })
  return servidor
}

interface Intento { socket: WebSocket; abierto: Promise<void>; rechazo: Promise<number> }

function conectar(opciones: { ticket?: string; origen?: string | null; protocolos?: string[]; ws?: WebSocket.ClientOptions } = {}): Intento {
  const protocolos = opciones.protocolos ?? (opciones.ticket ? [SUBPROTOCOLO, opciones.ticket] : [SUBPROTOCOLO])
  const headers: Record<string, string> = {}
  if (opciones.origen !== null) headers.origin = opciones.origen ?? ORIGEN
  const socket = new WebSocket(`ws://127.0.0.1:${servidor!.puerto()}`, protocolos, { headers, ...opciones.ws })
  abiertos.push(socket)
  socket.on('error', () => undefined)
  const abierto = new Promise<void>((resolver, rechazar) => {
    socket.once('open', () => resolver())
    socket.once('unexpected-response', () => rechazar(new Error('rechazada')))
  })
  // En los casos de rechazo nadie espera `abierto`: no es un error sin manejar.
  abierto.catch(() => undefined)
  return {
    socket,
    abierto,
    rechazo: new Promise((resolver) => socket.once('unexpected-response', (_req, res) => resolver(res.statusCode ?? 0))),
  }
}

function mensajes(socket: WebSocket): unknown[] {
  const recibidos: unknown[] = []
  socket.on('message', (datos) => recibidos.push(JSON.parse(String(datos))))
  return recibidos
}

const esperar = (ms: number) => new Promise((r) => setTimeout(r, ms))

afterEach(async () => {
  for (const s of abiertos.splice(0)) s.terminate()
  await servidor?.cerrar()
  servidor = null
})

describe('handshake', () => {
  it('rechaza un Origin ajeno o ausente con 403; el origen permitido con ticket válido entra (caso positivo)', async () => {
    await levantar()
    const ticket = await emitirTicket(randomUUID(), SECRETO)

    expect(await conectar({ ticket, origen: 'https://sitio-malicioso.example' }).rechazo).toBe(403)
    expect(await conectar({ ticket, origen: null }).rechazo).toBe(403)

    const bueno = conectar({ ticket })
    await bueno.abierto
    expect(bueno.socket.protocol).toBe(SUBPROTOCOLO)
  })

  it('rechaza con 401 sin ticket, con un ticket de otro secreto o vencido', async () => {
    await levantar()
    const usuario = randomUUID()
    expect(await conectar().rechazo).toBe(401)
    expect(await conectar({ ticket: await emitirTicket(usuario, 'x'.repeat(48)) }).rechazo).toBe(401)
    const vencido = await emitirTicket(usuario, SECRETO, new Date(Date.now() - 5 * 60_000))
    expect(await conectar({ ticket: vencido }).rechazo).toBe(401)
    // Sin el subprotocolo del portal, aunque el ticket sea bueno.
    const ticket = await emitirTicket(usuario, SECRETO)
    expect(await conectar({ protocolos: ['otro', ticket] }).rechazo).toBe(401)

    await conectar({ ticket }).abierto
  })

  it('limita las conexiones simultáneas por usuario (429)', async () => {
    await levantar({ maximoConexionesPorUsuario: 1 })
    const usuario = randomUUID()
    await conectar({ ticket: await emitirTicket(usuario, SECRETO) }).abierto
    expect(await conectar({ ticket: await emitirTicket(usuario, SECRETO) }).rechazo).toBe(429)
    // Otro usuario sí entra.
    await conectar({ ticket: await emitirTicket(randomUUID(), SECRETO) }).abierto
  })
})

describe('difusión de eventos', () => {
  it('entrega solo a los destinatarios, en todas sus pestañas, y sin la lista de destinatarios', async () => {
    await levantar()
    const ana = randomUUID()
    const beto = randomUUID()
    const leadId = randomUUID()
    const pestana1 = conectar({ ticket: await emitirTicket(ana, SECRETO) })
    const pestana2 = conectar({ ticket: await emitirTicket(ana, SECRETO) })
    const otro = conectar({ ticket: await emitirTicket(beto, SECRETO) })
    await Promise.all([pestana1.abierto, pestana2.abierto, otro.abierto])
    const [r1, r2, rOtro] = [mensajes(pestana1.socket), mensajes(pestana2.socket), mensajes(otro.socket)]

    const entregados = servidor!.difundir({ tipo: 'conversacion.actualizada', destinatarios: [ana], datos: { leadId } })
    await esperar(100)

    expect(entregados).toBe(2)
    expect(r1).toEqual([{ tipo: 'conversacion.actualizada', datos: { leadId } }])
    expect(r2).toEqual(r1)
    expect(rOtro).toEqual([])
  })
})

describe('keep-alive', () => {
  it('manda latidos y cierra la conexión que no responde pong; la que responde sigue abierta', async () => {
    await levantar({ intervaloLatidoMs: 100 })
    const sana = conectar({ ticket: await emitirTicket(randomUUID(), SECRETO) })
    const muda = conectar({ ticket: await emitirTicket(randomUUID(), SECRETO), ws: { autoPong: false } })
    await Promise.all([sana.abierto, muda.abierto])
    const latidos = mensajes(sana.socket)
    const cierreMuda = new Promise<number>((r) => muda.socket.once('close', (codigo) => r(codigo)))

    // terminate() no manda trama de cierre: el cliente ve 1006 (cierre anormal).
    expect(await cierreMuda).toBe(1006)
    await esperar(250)
    expect(sana.socket.readyState).toBe(WebSocket.OPEN)
    expect(latidos.filter((m) => (m as { tipo: string }).tipo === 'latido').length).toBeGreaterThanOrEqual(2)
  })

  it('cierra con 4000 al cumplir la duración máxima, para que el cliente renueve el ticket', async () => {
    await levantar({ duracionMaximaMs: 150 })
    const c = conectar({ ticket: await emitirTicket(randomUUID(), SECRETO) })
    await c.abierto
    const codigo = await new Promise<number>((r) => c.socket.once('close', (cod) => r(cod)))
    expect(codigo).toBe(4000)
    // El cliente recibe la trama de cierre ANTES de que el servidor termine su
    // propio cierre y saque la conexión de la lista: se espera a que lo haga
    // (en el runner de la CI esa ventana se vio; en local casi nunca).
    await expect.poll(() => servidor!.conexiones(), { timeout: 2000 }).toBe(0)
  })
})
