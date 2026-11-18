/**
 * Espera antes del intento `intento` (1, 2, 3...) de reconexión: exponencial
 * con tope y "equal jitter" (un valor al azar entre la mitad y el total), para
 * que muchos navegadores no reconecten todos a la vez cuando vuelve el
 * servidor. `aleatorio` es inyectable para las pruebas.
 */
export const ESPERA_BASE_MS = 1_000
export const ESPERA_MAXIMA_MS = 30_000

export function esperaReconexion(intento: number, aleatorio: () => number = Math.random): number {
  const exponente = Math.max(0, Math.min(intento - 1, 10))
  const tope = Math.min(ESPERA_MAXIMA_MS, ESPERA_BASE_MS * 2 ** exponente)
  return Math.round(tope / 2 + aleatorio() * (tope / 2))
}
