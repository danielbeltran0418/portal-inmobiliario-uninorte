import { test, expect } from '@playwright/test'
import { randomUUID } from 'node:crypto'
import sharp from 'sharp'
import { clienteAdmin, crearUsuarioDePrueba } from '../rls/ayudantes'
import { borrarFotoPrueba, r2Configurado, subirFotoPrueba } from './ayudantes-infra'

const admin = clienteAdmin()
let usuario = ''
let propiedad = ''
let ruta = ''
let barrio = { id: '', nombre: '', slug: '', ciudad: '' }
const titulo = `Casa catálogo ${randomUUID().slice(0, 8)}`

test.beforeAll(async () => {
  usuario = await crearUsuarioDePrueba({ correo: `catalogo-e2e-${randomUUID()}@prueba.test`, password: 'CatalogoE2ePrueba2026*', rol: 'vendedor' })
  const { data: barrios, error: eBarrio } = await admin.from('barrios').select('id,nombre,slug,ciudad').eq('activo', true).limit(1)
  if (eBarrio || !barrios?.length) throw new Error('Falta barrio de prueba')
  barrio = barrios[0]
  const { data: p, error } = await admin.from('propiedades').insert({ vendedor_id: usuario, barrio_id: barrio.id, slug: `catalogo-e2e-${randomUUID()}`, titulo, descripcion: 'Una casa luminosa para conocer el catálogo público.', precio: 98765432.12, operacion: 'venta', tipo_inmueble: 'casa' }).select('id').single()
  if (error) throw error
  propiedad = p.id
  // direccion vive en propiedades_ubicacion desde 20260914000100, no como
  // columna de `propiedades`.
  const { error: eUbicacion } = await admin.from('propiedades_ubicacion').insert({ propiedad_id: propiedad, direccion: 'DIRECCION SECRETA E2E' })
  if (eUbicacion) throw eUbicacion
  ruta = `${usuario}/${propiedad}/${randomUUID()}.webp`
  const bytes = await sharp({ create: { width: 80, height: 60, channels: 3, background: '#427166' } }).webp().toBuffer()
  // Fotos en Cloudflare R2 (Fase 1). Sin R2 configurado solo se crea la fila.
  await subirFotoPrueba(ruta, bytes)
  const { error: eImagen } = await admin.from('imagenes_propiedad').insert({ propiedad_id: propiedad, ruta_storage: ruta, alt_text: 'Fachada de la casa del catálogo', orden: 0 })
  if (eImagen) throw eImagen
  const { error: ePublicar } = await admin.from('propiedades').update({ estado: 'publicada' }).eq('id', propiedad)
  if (ePublicar) throw ePublicar
})
test.afterAll(async () => {
  if (propiedad) {
    await admin.from('propiedades').delete().eq('id', propiedad)
    await admin.from('rutas_publicas_propiedad').delete().eq('propiedad_id', propiedad)
  }
  if (ruta) {
    await borrarFotoPrueba(ruta)
    await admin.from('limpieza_almacenamiento').delete().eq('ruta', ruta)
  }
  if (usuario) await admin.auth.admin.deleteUser(usuario)
})
test('palabras clave: encuentra la casa por su titulo y no por un texto ajeno', async ({ page }) => {
  const marca = titulo.split(' ').at(-1)!
  await page.goto(`/${barrio.slug}`)
  await page.getByLabel('Palabras clave').fill(marca)
  await page.getByRole('button', { name: 'Filtrar', exact: true }).click()
  await expect(page).toHaveURL(new RegExp(`q=${marca}`))
  await expect(page.getByRole('link', { name: new RegExp(titulo) })).toBeVisible()

  // Busca tambien en la descripcion.
  await page.goto(`/${barrio.slug}?q=${encodeURIComponent('luminosa para conocer')}`)
  await expect(page.getByRole('link', { name: new RegExp(titulo) })).toBeVisible()

  await page.goto(`/${barrio.slug}?q=zzqqnoexiste`)
  await expect(page.getByRole('link', { name: new RegExp(titulo) })).toHaveCount(0)
})
test('visitante explora barrio, filtra, abre ficha y ve la foto sin dirección exacta', async ({ page }) => {
  // Portal nacional: la portada lleva a la ciudad, y la ciudad a sus barrios.
  await page.goto('/')
  await page.getByRole('link', { name: barrio.ciudad, exact: true }).click()
  await expect(page.getByRole('heading', { level: 1, name: `Propiedades en ${barrio.ciudad}` })).toBeVisible()
  await page.getByRole('link', { name: barrio.nombre, exact: true }).click()
  await page.getByLabel('Precio mínimo').fill('98765432.12')
  await page.getByLabel('Precio máximo').fill('98765432.12')
  await page.getByRole('button', { name: 'Filtrar', exact: true }).click()
  await expect(page).toHaveURL(/precio_min=98765432.12/)
  await page.getByRole('link', { name: new RegExp(titulo) }).click()
  await expect(page.getByRole('heading', { level: 1, name: titulo })).toBeVisible()
  const imagen = page.getByRole('img', { name: 'Fachada de la casa del catálogo' })
  await expect(imagen).toBeAttached()
  if (r2Configurado()) {
    // La foto llega de R2 por la URL firmada que emite /imagen/[id].
    await expect(imagen).toBeVisible()
    await expect.poll(() => imagen.evaluate((nodo: HTMLImageElement) => nodo.naturalWidth)).toBe(80)
  } else {
    test.info().annotations.push({ type: 'omitido', description: 'Carga real de la foto: requiere R2 (docs/R2.md)' })
  }
  expect(await page.content()).not.toContain('DIRECCION SECRETA E2E')
  await expect(page).toHaveTitle(new RegExp(titulo))
  // La canonica se comprueba sobre el HTML SERVIDO, no sobre el DOM, y el
  // "exactamente una" va aqui: un rastreador no navega por cliente, pide la
  // URL y lee la respuesta. Esto es lo que cubre el criterio.
  const htmlServido = await (await page.request.get(page.url())).text()
  // ?? [] a proposito: sin el, cero canonicas da un "Matcher error: received
  // has value null" en vez de un "expected 0 to be 1".
  expect((htmlServido.match(/rel="canonical"/g) ?? []).length).toBe(1)
  expect(htmlServido).toContain(`<link rel="canonical" href="${page.url()}"/>`)
  // En el DOM solo se exige que ESTE la de esta ficha, sin prohibir que haya
  // otra. El motivo es que este suite corre contra `next dev` (ver
  // playwright.config.ts) y en dev Next NO retira la canonica de la pagina
  // anterior al navegar por cliente: al venir del barrio quedan las dos para
  // siempre -- comprobado con 5s de poll. En un build de produccion si la
  // reemplaza y queda una sola, tambien comprobado. Exigir aqui "exactamente
  // una" seria afirmar una propiedad del modo desarrollo, no del producto, y
  // es lo que hacia fallar esta prueba de forma intermitente: solo cuando la
  // maquina iba cargada la canonica del barrio alcanzaba a aplicarse antes
  // del salto.
  await expect(page.locator(`link[rel="canonical"][href="${page.url()}"]`)).toHaveCount(1)
  const json = JSON.parse(await page.locator('script[type="application/ld+json"]').textContent() ?? '{}')
  expect(json['@type']).toBe('RealEstateListing')
  expect(json.offers.price).toBe(98765432.12)
  expect(JSON.stringify(json)).not.toContain('DIRECCION SECRETA E2E')
  const fichaUrl = page.url()
  // El sitemap principal lista el barrio; las fichas van en /sitemaps/fichas/{n},
  // y robots.txt enumera los dos.
  const mapa = await page.request.get('/sitemap.xml')
  expect(mapa.status()).toBe(200)
  expect(await mapa.text()).toContain(`/${barrio.slug}</loc>`)
  const fichas = await page.request.get('/sitemaps/fichas/0')
  expect(fichas.status()).toBe(200)
  expect(await fichas.text()).toContain(fichaUrl)
  const reglas = await page.request.get('/robots.txt')
  const robotsTxt = await reglas.text()
  expect(robotsTxt).toContain('Disallow: /panel')
  expect(robotsTxt).toContain('/sitemaps/fichas/0')
  const { data: otroBarrio, error: eBarrio } = await admin.from('barrios').select('id,slug').eq('activo', true).neq('id', barrio.id).limit(1).single()
  if (eBarrio) throw eBarrio
  const { error: eMover } = await admin.from('propiedades').update({ barrio_id: otroBarrio.id }).eq('id', propiedad)
  if (eMover) throw eMover
  const salto = await page.request.get(fichaUrl, { maxRedirects: 0 })
  expect(salto.status()).toBe(301)
  const nuevaUrl = new URL(salto.headers().location, fichaUrl)
  expect(nuevaUrl.pathname).toContain(`/${otroBarrio.slug}/`)
  expect((await page.request.get(nuevaUrl.href)).status()).toBe(200)
  const { error: ePausa } = await admin.from('propiedades').update({ estado: 'pausada' }).eq('id', propiedad)
  if (ePausa) throw ePausa
  expect(await (await page.request.get('/sitemap.xml')).text()).not.toContain(fichaUrl)
  expect((await page.request.get(fichaUrl, { maxRedirects: 0 })).status()).toBe(410)
  expect((await page.request.get(nuevaUrl.href)).status()).toBe(410)
  expect((await page.request.get('/barrio-inexistente/propiedad-inexistente')).status()).toBe(404)
})


