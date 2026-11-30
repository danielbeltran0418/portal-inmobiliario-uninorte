import { describe, it, expect, vi } from 'vitest'

vi.mock('server-only', () => ({}))

import { RESPUESTA_SEGURA, verificarRespuesta } from '@/lib/ia/salvaguarda'

// Las respuestas "inventadas" son reales: las dio qwen2.5:7b en la sonda de
// calidad cuando el contexto no traía lista de alternativas.

const PROPIEDAD = { precio: 350000000 }
const ALTERNATIVAS = [
  { ruta: '/riomar/roles-df8ac525', precio: 100000000 },
  { ruta: '/riomar/roles-dc050511', precio: 100000000 },
]

describe('verificarRespuesta: bloquea alternativas inventadas', () => {
  it.each([
    [
      'enlaces "#"',
      'Aquí tienes algunas: 1. **Apartamento moderno en Villa Carolina** - Precio: $300.000.000 - [Ver propiedad](#) 2. **Apartamento con terraza** - Precio: $310.000.000 - [Ver propiedad](#)',
    ],
    [
      'enlaces #link1',
      'Apartamento en Villa Carolina, 3 habitaciones - [Ver propiedad](#link1) 2. Apartamento, 80 m² - [Ver propiedad](#link2)',
    ],
    [
      'marcador [enlace a la propiedad]',
      'Podría interesarte el "Apartamento moderno y luminoso" que está a $300.000.000. Puedes revisarlo en este enlace: [enlace a la propiedad].',
    ],
    [
      'precios inventados sin enlace',
      '- Apartamento moderno en Villa Carolina: $300.000.000 - Apartamento familiar en Villa Carolina: $320.000.000',
    ],
    [
      'una ruta del portal que no está en la lista',
      'Mira esta: [Casa grande](/riomar/casa-inventada-123), está muy bien.',
    ],
  ])('%s → se reemplaza por la respuesta segura', (_caso, texto) => {
    const r = verificarRespuesta(texto, { propiedad: PROPIEDAD, alternativas: [], mensajeComprador: '¿hay algo más barato?' })
    expect(r.reemplazada).toBe(true)
    expect(r.texto).toBe(RESPUESTA_SEGURA)
  })

  it('un precio inventado se bloquea aunque haya lista real (positivo: los precios de la lista pasan)', () => {
    const inventado = 'Tengo la [Propiedad de prueba](/riomar/roles-df8ac525) por $100.000.000 y otra por $90.000.000.'
    expect(verificarRespuesta(inventado, { propiedad: PROPIEDAD, alternativas: ALTERNATIVAS, mensajeComprador: '' }).reemplazada).toBe(true)

    const real = 'Tengo la [Propiedad de prueba](/riomar/roles-df8ac525) por $100.000.000.'
    expect(verificarRespuesta(real, { propiedad: PROPIEDAD, alternativas: ALTERNATIVAS, mensajeComprador: '' })).toEqual({ texto: real, reemplazada: false })
  })
})

describe('verificarRespuesta: deja pasar lo que sí es verdad', () => {
  it.each([
    ['solo la ficha, con el precio en formato COP', '¡Hola! El precio es de $ 350.000.000 COP y cuenta con 3 habitaciones.'],
    ['el precio sin signo de pesos', 'Cuesta 350.000.000 pesos.'],
    ['sin cifras ni enlaces', 'La ficha no menciona mascotas; lo consultaré con el vendedor.'],
    [
      'alternativas reales con su enlace tal cual',
      'Opciones más económicas: - [Propiedad de prueba de roles](/riomar/roles-df8ac525) $100.000.000 - [Propiedad de prueba de roles](/riomar/roles-dc050511)',
    ],
  ])('%s', (_caso, texto) => {
    expect(verificarRespuesta(texto, { propiedad: PROPIEDAD, alternativas: ALTERNATIVAS, mensajeComprador: '' })).toEqual({
      texto,
      reemplazada: false,
    })
  })

  it('una cifra que dijo el propio comprador no cuenta como inventada', () => {
    const texto = 'Entiendo que tu presupuesto es de $280.000.000; esta propiedad cuesta $350.000.000.'
    const r = verificarRespuesta(texto, { propiedad: PROPIEDAD, alternativas: [], mensajeComprador: 'Tengo un presupuesto de 280.000.000' })
    expect(r.reemplazada).toBe(false)
  })

  it('la respuesta segura no menciona cifras ni enlaces (pasaría su propia verificación)', () => {
    expect(verificarRespuesta(RESPUESTA_SEGURA, { propiedad: PROPIEDAD, alternativas: [], mensajeComprador: '' }).reemplazada).toBe(false)
    expect(RESPUESTA_SEGURA).toMatch(/buscador del portal/)
  })
})
