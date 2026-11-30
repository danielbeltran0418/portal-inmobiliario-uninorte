import { describe, it, expect } from 'vitest'
import { ESPERA_MAXIMA_MS, esperaReconexion } from '@/components/tiempo-real/reconexion'

const SIEMPRE_CERO = () => 0
const SIEMPRE_UNO = () => 1

describe('espera de reconexión de tiempo real', () => {
  it('el primer intento espera entre 500 y 1000 ms según el azar', () => {
    expect(esperaReconexion(1, SIEMPRE_CERO)).toBe(500)
    expect(esperaReconexion(1, SIEMPRE_UNO)).toBe(1000)
    expect(esperaReconexion(1, () => 0.5)).toBe(750)
  })

  it('crece x2 en cada intento hasta llegar al tope', () => {
    for (let intento = 1; intento <= 4; intento++) {
      expect(esperaReconexion(intento + 1, SIEMPRE_UNO)).toBe(2 * esperaReconexion(intento, SIEMPRE_UNO))
    }
  })

  it('nunca supera 30000 ms, ni con intentos muy altos', () => {
    expect(esperaReconexion(50, SIEMPRE_UNO)).toBe(30_000)
    expect(ESPERA_MAXIMA_MS).toBe(30_000)
    for (const azar of [0, 0.25, 0.5, 0.999]) {
      expect(esperaReconexion(50, () => azar)).toBeLessThanOrEqual(30_000)
    }
  })

  it('nunca baja de la mitad del tope (con azar 0 espera la mitad)', () => {
    expect(esperaReconexion(50, SIEMPRE_CERO)).toBe(15_000)
    expect(esperaReconexion(1, SIEMPRE_CERO)).toBe(500)
  })

  it('un intento 0 o negativo se trata como el intento 1', () => {
    expect(esperaReconexion(0, SIEMPRE_CERO)).toBe(esperaReconexion(1, SIEMPRE_CERO))
    expect(esperaReconexion(0, SIEMPRE_UNO)).toBe(1000)
    expect(esperaReconexion(-3, SIEMPRE_UNO)).toBe(1000)
  })
})
