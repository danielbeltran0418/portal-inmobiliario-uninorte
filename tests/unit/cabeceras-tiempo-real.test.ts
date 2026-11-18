import { describe, it, expect, afterEach } from 'vitest'
import { construirCabeceras, origenTiempoReal } from '@/lib/seguridad/cabeceras'

const VARIABLE = 'NEXT_PUBLIC_TIEMPO_REAL_URL'

function directivaConexion(csp: string): string {
  return csp.split(';').map((d) => d.trim()).find((d) => d.startsWith('connect-src'))!
}

describe('origen de tiempo real en las cabeceras', () => {
  describe('origenTiempoReal', () => {
    it('devuelve esquema, host y puerto sin ruta ni query', () => {
      expect(origenTiempoReal('ws://127.0.0.1:56380/x?y')).toBe('ws://127.0.0.1:56380')
    })

    it('acepta wss:// con host', () => {
      expect(origenTiempoReal('wss://rt.ejemplo.com')).toBe('wss://rt.ejemplo.com')
    })

    it('rechaza http, javascript:, cadena vacía, ausente y texto que no es URL', () => {
      expect(origenTiempoReal('ws://127.0.0.1:56380')).toBe('ws://127.0.0.1:56380')

      expect(origenTiempoReal('http://x')).toBeNull()
      expect(origenTiempoReal('javascript:alert(1)')).toBeNull()
      expect(origenTiempoReal('')).toBeNull()
      expect(origenTiempoReal(undefined)).toBeNull()
      expect(origenTiempoReal('no es url')).toBeNull()
    })
  })

  describe('connect-src de la CSP', () => {
    const original = process.env[VARIABLE]

    afterEach(() => {
      if (original === undefined) delete process.env[VARIABLE]
      else process.env[VARIABLE] = original
    })

    it('incluye el origen WebSocket configurado y conserva los orígenes fijos', () => {
      process.env[VARIABLE] = 'ws://127.0.0.1:56380'

      const conexion = directivaConexion(construirCabeceras('n')['Content-Security-Policy'])

      expect(conexion).toContain('ws://127.0.0.1:56380')
      expect(conexion).toContain("'self'")
      expect(conexion).toContain('https://*.supabase.co')
    })

    it('no incluye una URL configurada con http:// ni su host', () => {
      process.env[VARIABLE] = 'http://malo.com'

      const conexion = directivaConexion(construirCabeceras('n')['Content-Security-Policy'])

      expect(conexion).not.toContain('malo.com')
      expect(conexion).not.toContain('http://malo.com')
      expect(conexion).toContain('https://*.supabase.co')
    })
  })
})
