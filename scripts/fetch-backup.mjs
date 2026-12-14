// Descarga el JSON del MITECO y lo guarda como copia de respaldo en public/.
// Si la API falla, no rompe el build: se conserva la copia anterior (si existe).
import { mkdir, writeFile } from 'node:fs/promises'

const URL =
  'https://sedeaplicaciones.minetur.gob.es/ServiciosRestCarburantes/PreciosCarburantes/EstacionesTerrestres/'

try {
  const res = await fetch(URL, { headers: { Accept: 'application/json' } })
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  const data = await res.json()
  if (!Array.isArray(data.ListaEESSPrecio) || data.ListaEESSPrecio.length === 0) {
    throw new Error('Respuesta sin estaciones')
  }
  await mkdir('public', { recursive: true })
  await writeFile('public/stations-backup.json', JSON.stringify(data))
  console.log(`Backup guardado: ${data.ListaEESSPrecio.length} estaciones`)
} catch (err) {
  console.warn(`No se pudo generar el backup (${err.message}); se continúa sin él.`)
}
