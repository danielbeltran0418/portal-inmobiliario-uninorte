// Programador de tareas periódicas: reemplaza los cron de Vercel.
// Uso: npm run programador   (lee .env.local)
//      npm run programador -- --ahora busquedas.notificar   publica una vez y sale
//
// En la hora de cada entrada de PROGRAMA publica la tarea con un id determinista
// (tarea + día UTC). No hace el trabajo: lo hacen los workers.
import { NOMBRES_TAREAS, type NombreTarea } from '../src/lib/colas/contratos'
import { PROGRAMA, idEjecucion, proximaEjecucion, type EntradaPrograma } from '../src/lib/colas/programa'
import { cerrarPublicador, publicarTarea } from '../src/lib/colas/publicador'

async function publicar(tarea: NombreTarea, id: string): Promise<void> {
  try {
    await publicarTarea(tarea as 'leads.barrer', {}, { id })
    console.log(`[programador] publicada ${id}`)
  } catch (error) {
    console.error(`[programador] no se pudo publicar ${id}:`, error instanceof Error ? error.message : error)
  }
}

function agendar(entrada: EntradaPrograma): void {
  const cuando = proximaEjecucion(entrada, new Date())
  console.log(`[programador] ${entrada.tarea} -> ${cuando.toISOString()}`)
  setTimeout(async () => {
    await publicar(entrada.tarea, idEjecucion(entrada.tarea, cuando))
    agendar(entrada)
  }, cuando.getTime() - Date.now())
}

async function principal(): Promise<void> {
  const indice = process.argv.indexOf('--ahora')
  if (indice !== -1) {
    const tarea = process.argv[indice + 1] as NombreTarea
    const permitidas = PROGRAMA.map((e) => e.tarea) as NombreTarea[]
    if (!NOMBRES_TAREAS.includes(tarea) || !permitidas.includes(tarea)) {
      console.error(`Tarea no programable. Usa una de: ${permitidas.join(', ')}`)
      process.exit(1)
    }
    // Ejecución manual: id con la hora exacta, para no consumir el id del día
    // y que la ejecución programada salga igual.
    await publicar(tarea, `${tarea}:manual:${new Date().toISOString()}`)
    await cerrarPublicador()
    return
  }
  PROGRAMA.forEach(agendar)
}

void principal()
