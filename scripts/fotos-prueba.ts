/**
 * Fotos de las publicaciones de demostración (scripts/sembrar-publicaciones-prueba.ts).
 *
 * Seis fotos por publicación, en scripts/fotos-prueba/<clave>/, generadas con IA
 * (el generador de imágenes de Figma) a la medida de cada ficha: si la ficha dice
 * piscina, terraza con BBQ o patio con árboles frutales, la galería lo muestra.
 * Sin personas, texto ni marcas. Se revisaron una a una para que el conjunto sea
 * coherente (por ejemplo, que la vista desde la ventana corresponda al piso).
 *
 * El orden es el de la galería y la primera es la portada: siempre el exterior.
 * Cada foto lleva su texto alternativo, que la ficha usa para lectores de pantalla.
 *
 * Solo sirven para datos de demostración: nunca se suben a publicaciones reales.
 */
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { procesarImagen } from '../src/lib/imagenes/procesar'

const CARPETA = join(__dirname, 'fotos-prueba')

export const FOTOS_POR_PROPIEDAD = 6

/** [archivo sin extensión, texto alternativo] en orden de galería. */
const CATALOGO = {
  'riomar-vista-mar': [
    ['01-fachada', 'Torre residencial blanca y de vidrio con palmeras y jardín en la entrada'],
    ['02-sala-comedor', 'Sala-comedor amplia con ventanal hacia el balcón y el mar al fondo'],
    ['03-balcon-vista-mar', 'Balcón en piso 12 con baranda de vidrio y vista panorámica al mar'],
    ['04-cocina', 'Cocina integral blanca con estufa a gas y la zona de ropas al fondo'],
    ['05-habitacion-principal', 'Habitación principal con cama doble, clóset y ventana con vista al mar'],
    ['06-piscina-conjunto', 'Piscina del conjunto con asoleadoras y palmeras junto a la torre'],
  ],
  'villa-santos-patio': [
    ['01-fachada', 'Casa de dos pisos con terraza en el segundo piso y garaje para dos carros'],
    ['02-sala-comedor', 'Sala y comedor con ventilador de techo y escalera al segundo piso'],
    ['03-cocina', 'Cocina remodelada con mesón de granito y barra con sillas altas'],
    ['04-habitacion-principal', 'Habitación principal con vestier y baño privado'],
    ['05-patio', 'Patio amplio con césped, palo de mango y comedor exterior'],
    ['06-terraza', 'Terraza cubierta del segundo piso con hamaca y vista a los árboles'],
  ],
  'el-prado-apartaestudio': [
    ['01-fachada', 'Edificio residencial de diez pisos en una calle arborizada de El Prado'],
    ['02-vista-general', 'Apartaestudio amoblado: cama doble, escritorio y cocineta en un solo espacio'],
    ['03-cama', 'Zona de la cama doble con mesa de noche y aire acondicionado'],
    ['04-cocineta', 'Cocineta equipada con estufa eléctrica, microondas y nevera pequeña'],
    ['05-escritorio', 'Escritorio con silla de oficina y repisa junto a la ventana'],
    ['06-bano', 'Baño con ducha de vidrio y agua caliente'],
  ],
  'boston-local-esquinero': [
    ['01-fachada-esquinera', 'Local esquinero con doble fachada en vidrio sobre vía principal'],
    ['02-interior', 'Interior vacío del local con piso en porcelanato y vitrinas a dos calles'],
    ['03-fondo-del-local', 'Fondo del local con puertas al baño y al depósito y punto de agua'],
    ['04-bano', 'Baño del local con sanitario, lavamanos y extractor'],
    ['05-deposito', 'Depósito con estanterías metálicas'],
    ['06-vista-a-la-avenida', 'Vista desde el local hacia la avenida comercial'],
  ],
  'alto-prado-piscina': [
    ['01-fachada-esquinera', 'Casa esquinera moderna de dos pisos con garaje para tres carros'],
    ['02-sala-doble-altura', 'Sala-comedor de doble altura con ventanales hacia la piscina'],
    ['03-cocina-con-isla', 'Cocina abierta con isla y puertas de vidrio hacia el jardín y la piscina'],
    ['04-piscina-y-jardin', 'Piscina privada con deck de madera, asoleadoras y jardín tropical'],
    ['05-habitacion-con-bano', 'Habitación con baño privado y ventana al jardín'],
    ['06-estudio', 'Estudio con escritorio de madera, biblioteca y vista al jardín'],
  ],
  'ciudad-jardin-oficina': [
    ['01-edificio', 'Edificio de oficinas en vidrio con portería y vigilancia'],
    ['02-espacio-de-trabajo', 'Oficina nueva con dos puestos de trabajo y vista a la ciudad desde el piso 6'],
    ['03-sala-de-reuniones', 'Sala de reuniones para cuatro personas con pantalla'],
    ['04-cocineta', 'Cocineta de la oficina con nevera pequeña, microondas y cafetera'],
    ['05-bano', 'Baño privado de la oficina'],
    ['06-recepcion-del-edificio', 'Recepción del edificio con ascensores y torniquetes de acceso'],
  ],
  'miramar-lote': [
    ['01-frente-del-lote', 'Frente del lote plano con muro bajo y reja, entre dos casas'],
    ['02-hacia-el-fondo', 'Lote de 10 por 25 metros visto desde la reja hacia el fondo'],
    ['03-hacia-la-calle', 'Lote visto desde el fondo hacia la calle residencial'],
    ['04-acometidas', 'Contadores de agua y luz y acometida de gas en el frente del lote'],
    ['05-calle-del-barrio', 'Calle residencial arborizada del barrio'],
    ['06-vista-aerea', 'Vista aérea del lote entre las casas de la manzana'],
  ],
  'riomar-penthouse': [
    ['01-torre', 'Torre residencial con el penthouse dúplex y su terraza en los pisos superiores'],
    ['02-sala-doble-altura', 'Sala de doble altura con escalera al segundo nivel y vista al mar'],
    ['03-terraza-bbq', 'Terraza privada con BBQ, comedor exterior y vista al mar al atardecer'],
    ['04-cocina', 'Cocina integral abierta con barra hacia la sala de doble altura'],
    ['05-habitacion-principal', 'Habitación principal con piso de madera y ventanal al mar'],
    ['06-gimnasio-conjunto', 'Gimnasio del conjunto con vista a la piscina'],
  ],
  'la-concepcion-casa': [
    ['01-fachada', 'Casa de un piso con garaje cubierto y antejardín'],
    ['02-sala-comedor', 'Sala-comedor con ventilador de techo y piso en cerámica'],
    ['03-cocina', 'Cocina integral blanca con estufa a gas'],
    ['04-habitacion', 'Habitación con cama doble, armario y ventilador de techo'],
    ['05-patio-y-zona-de-ropas', 'Patio con plantas y zona de ropas con lavadero y lavadora'],
    ['06-bano', 'Baño con ducha de vidrio y mueble de lavamanos'],
  ],
  'villa-carolina-apartamento': [
    ['01-conjunto', 'Conjunto residencial de dos torres con portería'],
    ['02-sala-con-balcon', 'Sala con salida al balcón y vista a los árboles'],
    ['03-cocina-y-zona-de-ropas', 'Cocina integral con la zona de ropas independiente al fondo'],
    ['04-habitacion-principal', 'Habitación principal con clóset empotrado y aire acondicionado'],
    ['05-bano', 'Baño con ducha de vidrio y mueble de lavamanos'],
    ['06-piscina-y-parque-infantil', 'Piscina y parque infantil del conjunto'],
  ],
} as const satisfies Record<string, ReadonlyArray<readonly [string, string]>>

export type ClaveFotos = keyof typeof CATALOGO

export const CLAVES_FOTOS = Object.keys(CATALOGO) as ClaveFotos[]

export interface FotoDemo {
  ruta: string
  alt: string
}

/** Las 6 fotos de una publicación, en orden de galería; la primera es la portada. */
export function fotosDePropiedad(clave: ClaveFotos): FotoDemo[] {
  return CATALOGO[clave].map(([archivo, alt]) => ({ ruta: join(CARPETA, clave, `${archivo}.jpg`), alt }))
}

/** La foto lista para subir: el mismo procesamiento que una foto de un vendedor real. */
export async function fotoComoWebp(ruta: string): Promise<Buffer> {
  return procesarImagen(await readFile(ruta))
}
