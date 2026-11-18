import { describe, it, expect, vi } from 'vitest';
import type { ConfirmChannel, ConsumeMessage } from 'amqplib';
import {
  DEMORAS_REINTENTO_MS,
  ErrorPermanente,
  MAXIMO_INTENTOS,
  aplicarDecision,
  decidir,
  intentosPrevios,
  type DependenciasConsumo,
} from '@/lib/colas/consumidor';
import {
  CABECERA_INTENTOS,
  CABECERA_MOTIVO,
  CABECERA_TAREA,
  EXCHANGE_MUERTOS,
  EXCHANGE_REINTENTOS,
} from '@/lib/colas/topologia';

const UUID = '0b8e6f0e-3c2a-4d5e-9f10-1a2b3c4d5e6f';

function contenidoValido(): Buffer {
  return Buffer.from(JSON.stringify({
    id: 'prueba-1',
    tarea: 'lead.atender',
    version: 1,
    creadoEn: '2026-11-18T10:00:00.000Z',
    datos: { leadId: UUID },
  }));
}

function depsFalsas(sobrescribir: Partial<DependenciasConsumo> = {}) {
  return {
    manejar: vi.fn<DependenciasConsumo['manejar']>(async () => undefined),
    yaProcesada: vi.fn<DependenciasConsumo['yaProcesada']>(async () => false),
    marcarProcesada: vi.fn<DependenciasConsumo['marcarProcesada']>(async () => undefined),
    registrar: vi.fn<NonNullable<DependenciasConsumo['registrar']>>(),
    ...sobrescribir,
  };
}

function mensajeFalso(): ConsumeMessage {
  return {
    content: contenidoValido(),
    fields: {},
    properties: { messageId: 'prueba-1', type: 'lead.atender', headers: { 'x-otro': 'v' } },
  } as unknown as ConsumeMessage;
}

function canalFalso(fallarPublicacion = false) {
  const publish = vi.fn((
    _exchange: string,
    _clave: string,
    _contenido: Buffer,
    _opciones: unknown,
    cb: (error?: Error | null) => void,
  ) => cb(fallarPublicacion ? new Error('broker caído') : null));
  const ack = vi.fn();
  const nack = vi.fn();
  return { canal: { publish, ack, nack } as unknown as ConfirmChannel, publish, ack, nack };
}

describe('decidir', () => {
  it('manda a la cola de muertos un mensaje inválido con su motivo, sin llamar a manejar', async () => {
    const deps = depsFalsas();

    const decision = await decidir(Buffer.from('no es json'), 0, deps);

    expect(decision).toEqual({ accion: 'muerto', motivo: 'json_invalido' });
    expect(deps.manejar).not.toHaveBeenCalled();
  });

  it('confirma como duplicada si la tarea ya fue procesada, sin llamar a manejar', async () => {
    const deps = depsFalsas({ yaProcesada: vi.fn<DependenciasConsumo['yaProcesada']>(async () => true) });

    const decision = await decidir(contenidoValido(), 0, deps);

    expect(decision).toEqual({ accion: 'ack', motivo: 'duplicada' });
    expect(deps.manejar).not.toHaveBeenCalled();
  });

  it('confirma como procesada y marca la tarea con (tarea, id) cuando el manejador termina bien', async () => {
    const deps = depsFalsas();

    const decision = await decidir(contenidoValido(), 0, deps);

    expect(decision).toEqual({ accion: 'ack', motivo: 'procesada' });
    expect(deps.marcarProcesada).toHaveBeenCalledWith('lead.atender', 'prueba-1');
  });

  it.each([0, 1, 2])('reintenta con intento y demora correctos cuando intentosHechos=%i', async (intentosHechos) => {
    const deps = depsFalsas({
      manejar: vi.fn<DependenciasConsumo['manejar']>(async () => {
        throw new Error('fallo transitorio');
      }),
    });

    const decision = await decidir(contenidoValido(), intentosHechos, deps);

    expect(decision).toEqual({
      accion: 'reintentar',
      intento: intentosHechos + 1,
      demoraMs: DEMORAS_REINTENTO_MS[intentosHechos],
    });
  });

  it('manda a muertos con motivo reintentos_agotados al llegar al máximo de intentos', async () => {
    const deps = depsFalsas({
      manejar: vi.fn<DependenciasConsumo['manejar']>(async () => {
        throw new Error('fallo transitorio');
      }),
    });

    const decision = await decidir(contenidoValido(), MAXIMO_INTENTOS - 1, deps);

    expect(decision).toEqual({ accion: 'muerto', motivo: 'reintentos_agotados' });
  });

  it('manda a muertos con motivo error_permanente en el primer intento', async () => {
    const deps = depsFalsas({
      manejar: vi.fn<DependenciasConsumo['manejar']>(async () => {
        throw new ErrorPermanente('no se arregla reintentando');
      }),
    });

    const decision = await decidir(contenidoValido(), 0, deps);

    expect(decision).toEqual({ accion: 'muerto', motivo: 'error_permanente' });
    expect(deps.manejar).toHaveBeenCalledTimes(1);
  });

  it('confirma como procesada aunque marcarProcesada lance, porque la tarea ya se hizo', async () => {
    const deps = depsFalsas({
      marcarProcesada: vi.fn<DependenciasConsumo['marcarProcesada']>(async () => {
        throw new Error('base caída');
      }),
    });

    const decision = await decidir(contenidoValido(), 0, deps);

    expect(decision).toEqual({ accion: 'ack', motivo: 'procesada' });
  });

  it('reintenta en el primer intento si yaProcesada lanza', async () => {
    const deps = depsFalsas({
      yaProcesada: vi.fn<DependenciasConsumo['yaProcesada']>(async () => {
        throw new Error('base caída');
      }),
    });

    const decision = await decidir(contenidoValido(), 0, deps);

    expect(decision).toEqual({ accion: 'reintentar', intento: 1, demoraMs: DEMORAS_REINTENTO_MS[0] });
    expect(deps.manejar).not.toHaveBeenCalled();
  });
});

describe('aplicarDecision', () => {
  it('republica en portal.reintentos con routing key = tarea, expiration y cabecera de intentos, y hace ack', async () => {
    const { canal, publish, ack, nack } = canalFalso();
    const mensaje = mensajeFalso();

    await aplicarDecision(canal, 'lead.atender', mensaje, { accion: 'reintentar', intento: 2, demoraMs: 30_000 });

    expect(publish).toHaveBeenCalledWith(
      EXCHANGE_REINTENTOS,
      'lead.atender',
      mensaje.content,
      expect.objectContaining({
        expiration: String(30_000),
        headers: expect.objectContaining({ [CABECERA_INTENTOS]: 2, 'x-otro': 'v' }),
      }),
      expect.any(Function),
    );
    expect(ack).toHaveBeenCalledWith(mensaje);
    expect(nack).not.toHaveBeenCalled();
  });

  it('republica en portal.muertos con cabeceras de motivo y tarea, y hace ack', async () => {
    const { canal, publish, ack, nack } = canalFalso();
    const mensaje = mensajeFalso();

    await aplicarDecision(canal, 'lead.atender', mensaje, { accion: 'muerto', motivo: 'reintentos_agotados' });

    expect(publish).toHaveBeenCalledWith(
      EXCHANGE_MUERTOS,
      '',
      mensaje.content,
      expect.objectContaining({
        headers: expect.objectContaining({
          [CABECERA_MOTIVO]: 'reintentos_agotados',
          [CABECERA_TAREA]: 'lead.atender',
        }),
      }),
      expect.any(Function),
    );
    expect(ack).toHaveBeenCalledWith(mensaje);
    expect(nack).not.toHaveBeenCalled();
  });

  it('hace ack sin publicar cuando la decisión es confirmar', async () => {
    const { canal, publish, ack } = canalFalso();
    const mensaje = mensajeFalso();

    await aplicarDecision(canal, 'lead.atender', mensaje, { accion: 'ack', motivo: 'procesada' });

    expect(publish).not.toHaveBeenCalled();
    expect(ack).toHaveBeenCalledWith(mensaje);
  });

  it('hace nack con requeue y no ack si el broker rechaza la republicación', async () => {
    const { canal, ack, nack } = canalFalso(true);
    const mensaje = mensajeFalso();

    await aplicarDecision(canal, 'lead.atender', mensaje, { accion: 'muerto', motivo: 'json_invalido' });

    expect(nack).toHaveBeenCalledWith(mensaje, false, true);
    expect(ack).not.toHaveBeenCalled();
  });
});

describe('intentosPrevios', () => {
  const conCabecera = (valor: unknown) => ({
    properties: { headers: valor === undefined ? undefined : { [CABECERA_INTENTOS]: valor } },
  }) as unknown as Pick<ConsumeMessage, 'properties'>;

  it('devuelve 0 cuando el mensaje no tiene la cabecera', () => {
    expect(intentosPrevios(conCabecera(undefined))).toBe(0);
  });

  it('lee el número de la cabecera cuando es un entero no negativo', () => {
    expect(intentosPrevios(conCabecera('2'))).toBe(2);
  });

  it('devuelve 0 cuando la cabecera es negativa o no numérica', () => {
    expect(intentosPrevios(conCabecera(-1))).toBe(0);
    expect(intentosPrevios(conCabecera('x'))).toBe(0);
  });
});
