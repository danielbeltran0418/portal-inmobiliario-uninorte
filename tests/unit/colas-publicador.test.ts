import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('server-only', () => ({}));

const { connectMock } = vi.hoisted(() => ({ connectMock: vi.fn() }));

vi.mock('amqplib', () => ({ connect: connectMock }));

import { cerrarPublicador, encolarOEjecutar, ErrorCola, publicarTarea } from '@/lib/colas/publicador';

const UUID = '0b8e6f0e-3c2a-4d5e-9f10-1a2b3c4d5e6f';

function crearBrokerFalso() {
  const publish = vi.fn((
    _exchange: string,
    _clave: string,
    _contenido: Buffer,
    _opciones: unknown,
    cb: (error?: Error | null) => void,
  ) => cb(null));
  const canal = {
    assertExchange: vi.fn().mockResolvedValue({}),
    assertQueue: vi.fn().mockResolvedValue({}),
    bindQueue: vi.fn().mockResolvedValue({}),
    publish,
    on: vi.fn(),
  };
  const modelo = {
    createConfirmChannel: vi.fn().mockResolvedValue(canal),
    on: vi.fn(),
    close: vi.fn().mockResolvedValue(undefined),
  };
  return { modelo, canal, publish };
}

describe('publicador de colas', () => {
  let urlOriginal: string | undefined;

  beforeEach(() => {
    urlOriginal = process.env.RABBITMQ_URL;
    connectMock.mockReset();
    connectMock.mockRejectedValue(new Error('broker no disponible'));
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  });

  afterEach(async () => {
    await cerrarPublicador();
    if (urlOriginal === undefined) delete process.env.RABBITMQ_URL;
    else process.env.RABBITMQ_URL = urlOriginal;
    vi.restoreAllMocks();
  });

  describe('sin RABBITMQ_URL', () => {
    it('publicarTarea lanza ErrorCola con codigo SIN_CONFIGURAR', async () => {
      delete process.env.RABBITMQ_URL;

      await expect(publicarTarea('lead.atender', { leadId: UUID })).rejects.toMatchObject({
        name: 'ErrorCola',
        codigo: 'SIN_CONFIGURAR',
      });
      await expect(publicarTarea('lead.atender', { leadId: UUID })).rejects.toBeInstanceOf(ErrorCola);
      expect(connectMock).not.toHaveBeenCalled();
    });

    it('encolarOEjecutar llama al respaldo una vez y devuelve en_linea', async () => {
      delete process.env.RABBITMQ_URL;
      const respaldo = vi.fn().mockResolvedValue(undefined);

      const resultado = await encolarOEjecutar('lead.atender', { leadId: UUID }, respaldo);

      expect(resultado).toBe('en_linea');
      expect(respaldo).toHaveBeenCalledTimes(1);
    });
  });

  describe('con un broker falso', () => {
    it('encolarOEjecutar devuelve encolada, no llama al respaldo y publica con persistencia y messageId del sobre', async () => {
      process.env.RABBITMQ_URL = 'amqp://broker-falso.test';
      const { modelo, publish } = crearBrokerFalso();
      connectMock.mockResolvedValue(modelo);
      const respaldo = vi.fn().mockResolvedValue(undefined);

      const resultado = await encolarOEjecutar('lead.atender', { leadId: UUID }, respaldo);

      expect(resultado).toBe('encolada');
      expect(respaldo).not.toHaveBeenCalled();
      expect(publish).toHaveBeenCalledTimes(1);

      const [exchange, clave, contenido, opciones] = publish.mock.calls[0];
      const sobre = JSON.parse((contenido as Buffer).toString('utf8'));
      expect(exchange).toBe('portal.tareas');
      expect(clave).toBe('lead.atender');
      expect(opciones).toEqual(expect.objectContaining({ persistent: true, messageId: sobre.id }));
      expect(sobre).toEqual(expect.objectContaining({ tarea: 'lead.atender', datos: { leadId: UUID } }));
    });
  });
});
