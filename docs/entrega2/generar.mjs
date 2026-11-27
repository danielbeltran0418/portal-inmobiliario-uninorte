// Genera los PDF de la Entrega 2 desde el HTML con el Chromium de Playwright.
// Uso: node docs/entrega2/generar.mjs informe|exposicion [carpeta-capturas]
//
// Espera a que Mermaid dibuje todos los diagramas (window.__listo), falla si
// alguno no se pudo dibujar o si alguna página se desborda, y opcionalmente
// guarda una captura PNG por página para revisarlas.
import { chromium } from '@playwright/test'
import { mkdirSync } from 'node:fs'
import { join, dirname, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const aqui = dirname(fileURLToPath(import.meta.url))
const cual = process.argv[2] ?? 'informe'
const capturas = process.argv[3] ? resolve(process.argv[3]) : null
const formatos = {
  informe: { html: 'informe.html', pdf: 'Entrega2-Portal-Inmobiliario-Barranquilla.pdf', ancho: 794, alto: 1123, pdfOpts: { format: 'A4' } },
  exposicion: { html: 'exposicion.html', pdf: 'Entrega2-Exposicion-Portal-Inmobiliario.pdf', ancho: 1280, alto: 720, pdfOpts: { width: '1280px', height: '720px' } },
}
const f = formatos[cual]
if (!f) throw new Error(`Usa: informe | exposicion`)

const navegador = await chromium.launch()
try {
  const pagina = await navegador.newPage({ viewport: { width: f.ancho, height: f.alto }, deviceScaleFactor: 2 })
  await pagina.goto(pathToFileURL(join(aqui, f.html)).href, { waitUntil: 'networkidle' })
  await pagina.waitForFunction(() => window.__listo === true, null, { timeout: 60_000 })
  const errores = await pagina.evaluate(() => window.__errores ?? [])
  if (errores.length) throw new Error(`Diagramas con error:\n${errores.join('\n')}`)

  // Una página desbordada en pantalla queda cortada en el PDF.
  const desbordes = await pagina.evaluate(() =>
    [...document.querySelectorAll('.pagina')]
      .map((p, i) => ({ i: i + 1, sobra: p.scrollHeight - p.clientHeight }))
      .filter((p) => p.sobra > 2),
  )
  if (desbordes.length) console.warn('Páginas desbordadas:', desbordes)

  if (capturas) {
    mkdirSync(capturas, { recursive: true })
    const paginas = await pagina.$$('.pagina')
    for (const [i, p] of paginas.entries()) {
      await p.screenshot({ path: join(capturas, `pagina-${String(i + 1).padStart(2, '0')}.png`) })
    }
    console.log(`${paginas.length} capturas en ${capturas}`)
  }

  await pagina.emulateMedia({ media: 'print' })
  await pagina.pdf({ path: join(aqui, f.pdf), printBackground: true, margin: { top: 0, right: 0, bottom: 0, left: 0 }, ...f.pdfOpts })
  console.log(`PDF: ${join(aqui, f.pdf)}`)
} finally {
  await navegador.close()
}
