import { describe, it, expect } from 'vitest';
import { idEjecucion, proximaEjecucion, type EntradaPrograma } from '@/lib/colas/programa';

const entrada: EntradaPrograma = { tarea: 'busquedas.notificar', horaUtc: 8, minutoUtc: 0 };

describe('proximaEjecucion', () => {
  it('devuelve la misma fecha si ahora es anterior a la hora de ese día', () => {
    const ahora = new Date('2026-11-18T07:00:00.000Z');

    expect(proximaEjecucion(entrada, ahora).toISOString()).toBe('2026-11-18T08:00:00.000Z');
  });

  it('devuelve el día siguiente si ahora es exactamente la hora (estrictamente posterior)', () => {
    const ahora = new Date('2026-11-18T08:00:00.000Z');

    expect(proximaEjecucion(entrada, ahora).toISOString()).toBe('2026-11-19T08:00:00.000Z');
  });

  it('devuelve el día siguiente si ahora ya pasó la hora', () => {
    const ahora = new Date('2026-11-18T09:00:00.000Z');

    expect(proximaEjecucion(entrada, ahora).toISOString()).toBe('2026-11-19T08:00:00.000Z');
  });

  it('cruza el fin de año sin error', () => {
    const ahora = new Date('2026-12-31T09:00:00.000Z');

    expect(proximaEjecucion(entrada, ahora).toISOString()).toBe('2027-01-01T08:00:00.000Z');
  });
});

describe('idEjecucion', () => {
  it('compone la tarea y el día UTC como "tarea:YYYY-MM-DD"', () => {
    const instante = new Date('2026-11-18T06:00:00.000Z');

    expect(idEjecucion('leads.barrer', instante)).toBe('leads.barrer:2026-11-18');
  });
});
