import { describe, it, expect } from 'vitest';
import { crearSobre, leerSobre } from '@/lib/colas/contratos';

const UUID = '0b8e6f0e-3c2a-4d5e-9f10-1a2b3c4d5e6f';

function sobreJson(cambios: Record<string, unknown> = {}): string {
  return JSON.stringify({
    id: 'lead.atender:prueba-1',
    tarea: 'lead.atender',
    version: 1,
    creadoEn: '2026-11-18T10:00:00.000Z',
    datos: { leadId: UUID },
    ...cambios,
  });
}

describe('crearSobre', () => {
  it('rechaza datos que no cumplen el contrato (leadId no uuid o claves extra)', () => {
    expect(() => crearSobre('lead.atender', { leadId: 'no-es-uuid' }, 'lead.atender:1')).toThrow();

    const conClaveExtra = { leadId: UUID, extra: 'sobra' };
    expect(() => crearSobre('lead.atender', conClaveExtra, 'lead.atender:1')).toThrow();
  });

  it('construye el sobre con versión, fecha y datos validados cuando los datos son correctos', () => {
    const ahora = new Date('2026-11-18T10:00:00.000Z');

    const sobre = crearSobre('lead.atender', { leadId: UUID }, 'lead.atender:1', ahora);

    expect(sobre).toEqual({
      id: 'lead.atender:1',
      tarea: 'lead.atender',
      version: 1,
      creadoEn: '2026-11-18T10:00:00.000Z',
      datos: { leadId: UUID },
    });
  });
});

describe('leerSobre', () => {
  it('devuelve json_invalido con texto que no es JSON (y ok con un sobre válido)', () => {
    expect(leerSobre(sobreJson())).toMatchObject({ ok: true });

    expect(leerSobre('esto no es json {')).toEqual({ ok: false, motivo: 'json_invalido' });
  });

  it('devuelve sobre_invalido con tarea desconocida o versión 2 (y ok con un sobre válido)', () => {
    expect(leerSobre(sobreJson())).toMatchObject({ ok: true });

    expect(leerSobre(sobreJson({ tarea: 'tarea.inexistente' }))).toEqual({ ok: false, motivo: 'sobre_invalido' });
    expect(leerSobre(sobreJson({ version: 2 }))).toEqual({ ok: false, motivo: 'sobre_invalido' });
  });

  it('devuelve datos_invalidos cuando los datos no cumplen el contrato de la tarea (y ok con datos válidos)', () => {
    const valido = leerSobre(Buffer.from(sobreJson(), 'utf8'));
    expect(valido).toEqual({
      ok: true,
      sobre: {
        id: 'lead.atender:prueba-1',
        tarea: 'lead.atender',
        version: 1,
        creadoEn: '2026-11-18T10:00:00.000Z',
        datos: { leadId: UUID },
      },
    });

    expect(leerSobre(sobreJson({ datos: { leadId: 'no-es-uuid' } }))).toEqual({ ok: false, motivo: 'datos_invalidos' });
  });
});
