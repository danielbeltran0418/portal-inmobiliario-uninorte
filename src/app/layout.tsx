import type { Metadata, Viewport } from "next";
import localFont from "next/font/local";
import { Cabecera } from "@/components/cabecera";
import { PieDePagina } from "@/components/pie-de-pagina";
import "./globals.css";

/**
 * Fraunces para titulos y Karla para el texto. El contraste entre una serif
 * con caracter y una sans humanista es lo que da el tono calido sin recargar
 * la pantalla: la personalidad vive en los titulos, y el texto corrido se
 * mantiene neutro y legible, que es lo que se lee comparando muchas fichas
 * seguidas desde el movil.
 *
 * Los archivos viven en el repo (src/fuentes/, subconjunto latino de
 * @fontsource-variable 5.3.0, licencia OFL al lado): con next/font/google el
 * build los descargaba de Google y fallaba si el equipo o la CI no llegaba a
 * fonts.gstatic.com. Son fuentes variables con el eje wght.
 */
const fuenteTitulo = localFont({
  src: "../fuentes/fraunces-latin-wght.woff2",
  variable: "--fuente-titulo",
  weight: "100 900",
  display: "swap",
});

const fuenteTexto = localFont({
  src: "../fuentes/karla-latin-wght.woff2",
  variable: "--fuente-texto",
  weight: "200 800",
  display: "swap",
});

/**
 * viewport-fit=cover deja pintar bajo el notch y activa env(safe-area-inset-*);
 * theme-color da a la barra de estado el color de la cabecera en cada esquema
 * (los valores son --fondo de globals.css). No se fija maximumScale ni
 * userScalable: bloquear el zoom es un fallo de accesibilidad.
 */
export const viewport: Viewport = {
  viewportFit: "cover",
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#FBF8F3" },
    { media: "(prefers-color-scheme: dark)", color: "#15120D" },
  ],
};

/**
 * Origen publico para resolver las URLs relativas de metadata (OG, canonicas
 * de paginas sin metadata propia). Sin la variable no se inventa uno: cada
 * pagina con metadata propia ya usa urlPublica(), que si exige la variable.
 */
function origenPublico(): URL | undefined {
  try {
    return new URL(process.env.NEXT_PUBLIC_APP_URL ?? "");
  } catch {
    return undefined;
  }
}

export const metadata: Metadata = {
  metadataBase: origenPublico(),
  title: "Portal inmobiliario",
  description: "Publica y encuentra propiedades en venta y en arriendo.",
};

/**
 * Un nonce de CSP es, por definicion, distinto en cada peticion: un HTML
 * generado durante el build no puede llevarlo.
 *
 * Sin esto, `next build` prerenderizaba /login, /panel, / y las demas a
 * .next/server/app/*.html y `next start` devolvia ese archivo tal cual
 * (comprobado: el HTML servido era byte a byte identico al del build).
 * app-render -- que es quien lee la CSP de la PETICION y le pone el nonce a
 * los <script> de Next -- no llegaba a ejecutarse. Y como la politica lleva
 * 'strict-dynamic', el navegador ignora 'self': esos <script> sin nonce
 * quedaban bloqueados y la pagina no hidrataba.
 *
 * force-dynamic en el layout raiz se propaga a todos los segmentos de abajo.
 * Se paga el prerender estatico: ese es el precio inevitable de un nonce por
 * peticion, no una limitacion de esta implementacion. Si el SP1 necesita
 * cachear el catalogo publico, la salida no es quitar el nonce sino servir esa
 * ruta con una politica propia sin 'strict-dynamic'.
 */
export const dynamic = "force-dynamic";

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html
      lang="es"
      className={`${fuenteTitulo.variable} ${fuenteTexto.variable} h-full antialiased`}
    >
      <body className="min-h-full flex flex-col">
        <Cabecera />
        <div className="flex-1 flex flex-col">{children}</div>
        <PieDePagina />
      </body>
    </html>
  );
}
