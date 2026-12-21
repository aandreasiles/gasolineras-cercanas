import type {
  FuelKey,
  Prices,
  RawStation,
  RawStationsResponse,
  Station,
} from '../types'
import { parseSpanishNumber } from '../utils/parse'

const STATIONS_JSON_URL = `${import.meta.env.BASE_URL}stations.json`
const LEGACY_MITECO_URL =
  'https://sedeaplicaciones.minetur.gob.es/ServiciosRestCarburantes/PreciosCarburantes/EstacionesTerrestres/'

const CACHE_KEY = 'gasolineras-cercanas:stations:v2'
const CACHE_TTL_MS = 30 * 60 * 1000

interface CacheEntry {
  timestamp: number
  fetchedAt: string
  stations: Station[]
}

function mapRawStation(raw: RawStation): Station | null {
  const lat = parseSpanishNumber(raw.Latitud)
  const lng = parseSpanishNumber(raw['Longitud (WGS84)'])
  if (lat === null || lng === null) return null

  const prices: Prices = {
    gasoline95: parseSpanishNumber(raw['Precio Gasolina 95 E5']),
    gasoline98: parseSpanishNumber(raw['Precio Gasolina 98 E5']),
    diesel: parseSpanishNumber(raw['Precio Gasoleo A']),
    dieselPremium: parseSpanishNumber(raw['Precio Gasoleo Premium']),
    glp: parseSpanishNumber(raw['Precio Gases licuados del petróleo']),
  }

  return {
    id: raw.IDEESS,
    name: raw['Rótulo'].trim(),
    address: raw['Dirección'],
    municipality: raw.Municipio,
    province: raw.Provincia,
    schedule: raw.Horario,
    lat,
    lng,
    prices,
  }
}

function readCache(allowStale = false): CacheEntry | null {
  try {
    const raw = localStorage.getItem(CACHE_KEY)
    if (!raw) return null
    const entry: CacheEntry = JSON.parse(raw)
    if (!Array.isArray(entry.stations) || entry.stations.length === 0) return null
    if (!allowStale && Date.now() - entry.timestamp > CACHE_TTL_MS) return null
    return entry
  } catch {
    return null
  }
}

function writeCache(entry: CacheEntry): void {
  try {
    localStorage.setItem(CACHE_KEY, JSON.stringify(entry))
  } catch {
    // localStorage no disponible: seguimos sin cachear
  }
}

export interface StationsResult {
  stations: Station[]
  fetchedAt: string
}

async function fetchStaticStations(): Promise<StationsResult> {
  const response = await fetch(STATIONS_JSON_URL, {
    headers: { Accept: 'application/json' },
  })
  if (!response.ok) {
    throw new Error(
      `Error al cargar los datos de estaciones (código ${response.status})`,
    )
  }
  const data: StationsResult = await response.json()
  if (!Array.isArray(data.stations) || data.stations.length === 0) {
    throw new Error('Los datos de estaciones están vacíos')
  }
  return data
}

async function fetchLegacyMitecoStations(): Promise<StationsResult> {
  const response = await fetch(LEGACY_MITECO_URL, {
    headers: { Accept: 'application/json' },
  })
  if (!response.ok) {
    throw new Error(
      `Error al consultar la API del MITECO (código ${response.status})`,
    )
  }

  const data: RawStationsResponse = await response.json()
  const stations = data.ListaEESSPrecio.map(mapRawStation).filter(
    (station): station is Station => station !== null,
  )
  return { stations, fetchedAt: data.Fecha }
}

export async function fetchAllStations(): Promise<StationsResult> {
  const cached = readCache()
  if (cached) return { stations: cached.stations, fetchedAt: cached.fetchedAt }

  let result: StationsResult
  try {
    result = await fetchStaticStations()
  } catch (staticError) {
    try {
      result = await fetchLegacyMitecoStations()
    } catch {
      const stale = readCache(true)
      if (stale) return { stations: stale.stations, fetchedAt: stale.fetchedAt }
      throw staticError
    }
  }

  writeCache({
    timestamp: Date.now(),
    fetchedAt: result.fetchedAt,
    stations: result.stations,
  })
  return result
}

export function formatFuelPrice(price: number | null): string {
  return price === null ? '—' : `${price.toFixed(3).replace('.', ',')} €/L`
}

export function cheapestFuel(station: Station): {
  price: number | null
  key: FuelKey
} | null {
  let best: { price: number; key: FuelKey } | null = null
  const entries = Object.entries(station.prices) as [FuelKey, number | null][]
  for (const [key, price] of entries) {
    if (price !== null && (best === null || price < best.price)) {
      best = { price, key }
    }
  }
  return best ? { price: best.price, key: best.key } : null
}