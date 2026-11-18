import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('server-only', () => ({}));

const { sendMailMock, createTransportMock, resendSendMock } = vi.hoisted(() => {
  const sendMailMock = vi.fn();
  const createTransportMock = vi.fn(() => ({ sendMail: sendMailMock }));
  const resendSendMock = vi.fn();
  return { sendMailMock, createTransportMock, resendSendMock };
});

vi.mock('nodemailer', () => ({ createTransport: createTransportMock }));

vi.mock('resend', () => {
  const MockResend = class {
    emails = { send: resendSendMock };
  };
  return { Resend: MockResend };
});

import { correoConfigurado, enviarCorreo, ErrorCorreo, type Correo } from '@/lib/correo/enviar';

const VARIABLES = [
  'SMTP_HOST',
  'SMTP_PORT',
  'SMTP_USER',
  'SMTP_PASS',
  'CORREO_REMITENTE',
  'RESEND_API_KEY',
  'RESEND_FROM',
] as const;

const correo: Correo = {
  para: 'comprador@prueba.test',
  asunto: 'Asunto de prueba',
  html: '<p>Hola</p>',
  texto: 'Hola',
};

describe('correo: enviarCorreo y correoConfigurado', () => {
  beforeEach(() => {
    for (const variable of VARIABLES) delete process.env[variable];
    sendMailMock.mockReset();
    sendMailMock.mockResolvedValue({ messageId: 'smtp-1' });
    resendSendMock.mockReset();
    resendSendMock.mockResolvedValue({ data: { id: 'email-1' }, error: null });
  });

  it('sin transporte ni remitente: correoConfigurado es false y enviarCorreo lanza SIN_CONFIGURAR sin llamar a ningún transporte', async () => {
    expect(correoConfigurado()).toBe(false);

    await expect(enviarCorreo(correo)).rejects.toBeInstanceOf(ErrorCorreo);
    await expect(enviarCorreo(correo)).rejects.toMatchObject({ codigo: 'SIN_CONFIGURAR' });
    expect(sendMailMock).not.toHaveBeenCalled();
    expect(resendSendMock).not.toHaveBeenCalled();
  });

  it('con SMTP_HOST, SMTP_PORT y CORREO_REMITENTE envía por sendMail y no usa Resend', async () => {
    process.env.SMTP_HOST = 'localhost';
    process.env.SMTP_PORT = '56325';
    process.env.CORREO_REMITENTE = 'Portal <no-responder@portal.test>';
    expect(correoConfigurado()).toBe(true);

    await enviarCorreo(correo);

    expect(sendMailMock).toHaveBeenCalledTimes(1);
    expect(sendMailMock).toHaveBeenCalledWith(expect.objectContaining({
      from: 'Portal <no-responder@portal.test>',
      to: 'comprador@prueba.test',
      subject: 'Asunto de prueba',
    }));
    expect(resendSendMock).not.toHaveBeenCalled();
  });

  it('con RESEND_API_KEY y RESEND_FROM sin SMTP_HOST envía por Resend con to en lista', async () => {
    process.env.RESEND_API_KEY = 're_clave_de_prueba';
    process.env.RESEND_FROM = 'Portal <alertas@portal.test>';
    expect(correoConfigurado()).toBe(true);

    await enviarCorreo(correo);

    expect(resendSendMock).toHaveBeenCalledTimes(1);
    expect(resendSendMock).toHaveBeenCalledWith(expect.objectContaining({
      from: 'Portal <alertas@portal.test>',
      to: ['comprador@prueba.test'],
      subject: 'Asunto de prueba',
    }));
    expect(sendMailMock).not.toHaveBeenCalled();
  });

  it('si sendMail rechaza, lanza ErrorCorreo con codigo FALLO', async () => {
    process.env.SMTP_HOST = 'localhost';
    process.env.SMTP_PORT = '56325';
    process.env.CORREO_REMITENTE = 'Portal <no-responder@portal.test>';
    sendMailMock.mockRejectedValue(new Error('ECONNREFUSED'));

    const error = await enviarCorreo(correo).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ErrorCorreo);
    expect(error).toMatchObject({ codigo: 'FALLO' });
  });
});
