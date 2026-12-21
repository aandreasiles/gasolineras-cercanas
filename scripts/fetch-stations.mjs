// Descarga los precios oficiales de carburantes del MITECO (vía Geoportal oficial
// y con respaldo a la API REST clásica o a la última copia publicada) y genera
// public/stations.json listo para el frontend.
import { mkdir, writeFile } from 'node:fs/promises'

const GEOPORTAL_URL =
  'https://geoportalgasolineras.es/geoportal/rest/busquedaEstaciones'
const LEGACY_MITECO_URL =
  'https://sedeaplicaciones.minetur.gob.es/ServiciosRestCarburantes/PreciosCarburantes/EstacionesTerrestres/'
const PUBLISHED_FALLBACK_URL =
  'https://aandreasiles.github.io/gasolineras-cercanas/stations.json'

const PRODUCT_IDS = [
  { key: 'gasoline95', id: 1 },
  { key: 'gasoline98', id: 3 },
  { key: 'diesel', id: 4 },
  { key: 'dieselPremium', id: 5 },
  { key: 'glp', id: 17 },
]

function parseSpanishNumber(value) {
  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : null
  }
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  if (!trimmed) return null
  const parsed = Number(trimmed.replace(',', '.'))
  return Number.isFinite(parsed) ? parsed : null
}

function formatMadridNow() {
  const parts = new Intl.DateTimeFormat('es-ES', {
    timeZone: 'Europe/Madrid',
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(new Date())
  const get = (type) => parts.find((p) => p.type === type)?.value ?? ''
  return `${get('day')}/${get('month')}/${get('year')} ${get('hour')}:${get('minute')}`
}

async function fetchGeoportalProduct(idProducto) {
  const body = {
    tipoEstacion: 'EESS',
    idProvincia: null,
    idMunicipio: null,
    idProducto,
    rotulo: '',
    eessEconomicas: false,
    conPlanesDescuento: false,
    horarioInicial: '',
    horarioFinal: '',
    calle: '',
    numero: '',
    codPostal: '',
    tipoVenta: null,
    tipoServicio: null,
    idOperador: null,
    nombrePlan: '',
    idTipoDestinatario: null,
    x0: '',
    y0: '',
    x1: '',
    y1: '',
  }

  const res = await fetch(GEOPORTAL_URL, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json; charset=UTF-8',
      Accept: 'application/json',
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(45_000),
  })

  if (!res.ok) {
    throw new Error(`Geoportal HTTP ${res.status} (producto ${idProducto})`)
  }

  const data = await res.json()
  if (Array.isArray(data.errors) && data.errors.length > 0) {
    throw new Error(`Geoportal error: ${data.errors.join(', ')}`)
  }
  if (!Array.isArray(data.estaciones)) {
    throw new Error(`Geoportal sin lista de estaciones (producto ${idProducto})`)
  }

  return data.estaciones
}

async function fetchFromGeoportal() {
  const results = await Promise.all(
    PRODUCT_IDS.map(async ({ key, id }) => ({
      key,
      items: await fetchGeoportalProduct(id),
    })),
  )

  const byId = new Map()

  for (const { key, items } of results) {
    for (const item of items) {
      const est = item?.estacion
      if (!est || est.id == null) continue

      const lat = parseSpanishNumber(est.coordenadaY_dec)
      const lng = parseSpanishNumber(est.coordenadaX_dec)
      if (lat === null || lng === null || (lat === 0 && lng === 0)) continue

      const id = String(est.id)
      let station = byId.get(id)
      if (!station) {
        station = {
          id,
          name: (est.rotulo ?? '').trim() || 'Sin rótulo',
          address: (est.direccion ?? '').trim(),
          municipality: (est.municipio ?? '').trim(),
          province: (est.provincia ?? '').trim(),
          schedule: (est.horario ?? '').trim(),
          lat,
          lng,
          prices: {
            gasoline95: null,
            gasoline98: null,
            diesel: null,
            dieselPremium: null,
            glp: null,
          },
        }
        byId.set(id, station)
      }

      const price = parseSpanishNumber(item.precio)
      if (price !== null && price > 0) {
        station.prices[key] = price
      }
    }
  }

  const stations = Array.from(byId.values())
  if (stations.length === 0) {
    throw new Error('Geoportal devolvió 0 estaciones válidas')
  }

  return {
    fetchedAt: formatMadridNow(),
    stations,
  }
}

async function fetchFromLegacyMiteco() {
  const res = await fetch(LEGACY_MITECO_URL, {
    headers: { Accept: 'application/json' },
    signal: AbortSignal.timeout(30_000),
  })
  if (!res.ok) throw new Error(`MITECO REST HTTP ${res.status}`)

  const data = await res.json()
  if (!Array.isArray(data.ListaEESSPrecio) || data.ListaEESSPrecio.length === 0) {
    throw new Error('MITECO REST sin estaciones')
  }

  const stations = []
  for (const raw of data.ListaEESSPrecio) {
    const lat = parseSpanishNumber(raw.Latitud)
    const lng = parseSpanishNumber(raw['Longitud (WGS84)'])
    if (lat === null || lng === null || (lat === 0 && lng === 0)) continue

    stations.push({
      id: String(raw.IDEESS),
      name: (raw['Rótulo'] ?? '').trim() || 'Sin rótulo',
      address: (raw['Dirección'] ?? '').trim(),
      municipality: (raw.Municipio ?? '').trim(),
      province: (raw.Provincia ?? '').trim(),
      schedule: (raw.Horario ?? '').trim(),
      lat,
      lng,
      prices: {
        gasoline95: parseSpanishNumber(raw['Precio Gasolina 95 E5']),
        gasoline98: parseSpanishNumber(raw['Precio Gasolina 98 E5']),
        diesel: parseSpanishNumber(raw['Precio Gasoleo A']),
        dieselPremium: parseSpanishNumber(raw['Precio Gasoleo Premium']),
        glp: parseSpanishNumber(raw['Precio Gases licuados del petróleo']),
      },
    })
  }

  if (stations.length === 0) {
    throw new Error('MITECO REST devolvió 0 estaciones válidas')
  }

  return {
    fetchedAt: data.Fecha || formatMadridNow(),
    stations,
  }
}

async function fetchFromPublishedFallback() {
  const res = await fetch(PUBLISHED_FALLBACK_URL, {
    headers: { Accept: 'application/json' },
    signal: AbortSignal.timeout(15_000),
  })
  if (!res.ok) throw new Error(`Fallback publicado HTTP ${res.status}`)
  const data = await res.json()
  if (!Array.isArray(data.stations) || data.stations.length === 0) {
    throw new Error('Fallback publicado sin estaciones')
  }
  return data
}

const isScheduled = process.env.GITHUB_EVENT_NAME === 'schedule'

const sources = [
  { name: 'Geoportal MITECO', fn: fetchFromGeoportal },
  { name: 'API REST MITECO', fn: fetchFromLegacyMiteco },
]

// En despliegues manuales o por push, si ambas APIs del MITECO fallan,
// conservamos el último stations.json publicado para no romper la web.
// En ejecuciones programadas (cron), preferimos fallar sin re-desplegar.
if (!isScheduled) {
  sources.push({ name: 'Copia publicada', fn: fetchFromPublishedFallback })
}

let result = null
const errors = []

for (const source of sources) {
  try {
    result = await source.fn()
    console.log(
      `[fetch-stations] OK desde ${source.name}: ${result.stations.length} estaciones (${result.fetchedAt})`,
    )
    break
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    console.warn(`[fetch-stations] Falló ${source.name}: ${msg}`)
    errors.push(`${source.name}: ${msg}`)
  }
}

if (!result) {
  console.error(
    `[fetch-stations] No se pudieron obtener datos de ninguna fuente:\n- ${errors.join('\n- ')}`,
  )
  process.exit(1)
}

await mkdir('public', { recursive: true })
await writeFile('public/stations.json', JSON.stringify(result))
console.log('[fetch-stations] Guardado en public/stations.json')
