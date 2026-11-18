import 'server-only';
import { enviarCorreo } from '@/lib/correo/enviar';
import { urlPublica } from '@/lib/catalogo/seo';
import type { PropiedadCoincidente } from './busquedas';

export interface DatosDigestBusqueda {
  destinatarioEmail: string;
  nombreBusqueda: string;
  tokenBaja: string;
  propiedades: PropiedadCoincidente[];
}

function escaparHtml(texto: string): string {
  return texto
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatearPrecio(precio: number, moneda: string): string {
  return new Intl.NumberFormat('es-CO', { style: 'currency', currency: moneda, maximumFractionDigits: 0 }).format(precio);
}

function urlFicha(p: PropiedadCoincidente): string {
  return urlPublica(`/${p.barrioSlug}/${p.slug}`);
}

function urlImagen(p: PropiedadCoincidente): string {
  return p.imagenId ? urlPublica(`/imagen/${p.imagenId}`) : urlPublica('/og-fallback.jpg');
}

function armarTexto(datos: DatosDigestBusqueda, urlBaja: string): string {
  const lineasPropiedades = datos.propiedades
    .map((p) => `- ${p.titulo} — ${formatearPrecio(p.precio, p.moneda)} — ${p.barrioSlug}\n  ${urlFicha(p)}`)
    .join('\n\n');

  return [
    datos.nombreBusqueda,
    '',
    `Encontramos ${datos.propiedades.length} propiedad(es) nueva(s) que coinciden con esta busqueda:`,
    '',
    lineasPropiedades,
    '',
    '¿Ya no quieres recibir estas alertas? Dejar de recibir esta busqueda:',
    urlBaja,
  ].join('\n');
}

function armarHtml(datos: DatosDigestBusqueda, urlBaja: string): string {
  const filasPropiedades = datos.propiedades
    .map(
      (p) => `
        <tr>
          <td style="padding:12px 0;border-bottom:1px solid #e5e7eb;">
            <a href="${urlFicha(p)}" style="text-decoration:none;color:#111827;">
              <img src="${urlImagen(p)}" alt="${escaparHtml(p.titulo)}" width="120" style="border-radius:8px;display:block;margin-bottom:8px;" />
              <strong>${escaparHtml(p.titulo)}</strong><br/>
              ${formatearPrecio(p.precio, p.moneda)} · ${escaparHtml(p.barrioSlug)}
            </a>
          </td>
        </tr>`
    )
    .join('');

  return `
    <div style="font-family:sans-serif;max-width:480px;margin:0 auto;">
      <h2>${escaparHtml(datos.nombreBusqueda)}</h2>
      <p>Encontramos ${datos.propiedades.length} propiedad(es) nueva(s) que coinciden con esta búsqueda:</p>
      <table style="width:100%;border-collapse:collapse;">${filasPropiedades}</table>
      <p style="margin-top:24px;font-size:12px;color:#6b7280;">
        ¿Ya no quieres recibir estas alertas?
        <a href="${urlBaja}">Dejar de recibir esta búsqueda</a>.
      </p>
    </div>`;
}

export async function enviarDigestBusqueda(datos: DatosDigestBusqueda): Promise<void> {
  const urlBaja = urlPublica(`/notificaciones/baja?token=${datos.tokenBaja}`);
  // SMTP (Mailpit en local) o Resend, segun el entorno: ver src/lib/correo/enviar.ts.
  await enviarCorreo({
    para: datos.destinatarioEmail,
    asunto: `Nuevas propiedades para "${datos.nombreBusqueda}"`,
    html: armarHtml(datos, urlBaja),
    texto: armarTexto(datos, urlBaja),
  });
}
