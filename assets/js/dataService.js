// dataService.js

/**
 * @module dataService
 * Handles fetching and caching of historical and recent weather data.
 */

import { debugEvent, debugWeather } from './debug.js';
import {
    fetchWithTimeout,
    formatDateLocal,
    isValidDate,
    parseDateStringLocal
} from './utils.js';

// Use the precision shown on the map for both the URL and cache identity.
// Fixed-width decimals also keep the old 0.01-degree cache keys separate.
export const WEATHER_DECIMALS = 5;

function weatherPoint(lat, lon) {
    return { latitude: lat.toFixed(WEATHER_DECIMALS), longitude: lon.toFixed(WEATHER_DECIMALS) };
}

export const HISTORICAL_DATA_START_YEAR = 1940;
export const CURRENT_YEAR_CACHE_MAX_AGE_MS = 6 * 60 * 60 * 1000;
export const RECENT_CACHE_MAX_AGE_MS = 60 * 60 * 1000;
const CACHE_ENTRY_VERSION = 1;

export class OpenMeteoError extends Error {
    constructor(message, cause = null) {
        super(message);
        this.name = "OpenMeteoError";
        this.isOpenMeteoError = true;
        if (cause) {
            this.cause = cause;
        }
    }
}

export function isOpenMeteoError(error) {
    return Boolean(error && error.isOpenMeteoError);
}

function validateTemperatureVariable(variable) {
    if (!['temperature_2m_mean', 'temperature_2m_min'].includes(variable)) {
        throw new TypeError(`Unsupported temperature variable: ${variable}`);
    }
}

function ensureDailyData(data, context, variable = 'temperature_2m_mean') {
    const dates = data?.daily?.time;
    const temperatures = data?.daily?.[variable];
    if (
        !Array.isArray(dates)
        || !Array.isArray(temperatures)
        || dates.length !== temperatures.length
    ) {
        throw new OpenMeteoError(`Invalid Open-Meteo response${context ? ` (${context})` : ""}.`);
    }
}

/**
 * Adds valid daily temperatures to a date-keyed collection.
 * Missing values are omitted so that they remain distinguishable from measured zeroes.
 * @param {Object} target - Date-keyed temperature collection.
 * @param {Object} data - Open-Meteo daily response.
 * @param {boolean} overwrite - Whether valid existing entries may be replaced.
 * @param {string} variable - Daily mean or minimum temperature field.
 */
export function mergeValidDailyTemperatures(target, data, overwrite = true, variable = 'temperature_2m_mean') {
    validateTemperatureVariable(variable);
    ensureDailyData(data, "daily-merge", variable);
    const { time, [variable]: temperatures } = data.daily;

    for (let index = 0; index < time.length; index++) {
        const dateKey = time[index];
        const temperature = temperatures[index];
        if (
            !parseDateStringLocal(dateKey)
            || typeof temperature !== "number"
            || !Number.isFinite(temperature)
        ) {
            continue;
        }
        if (!overwrite && Object.prototype.hasOwnProperty.call(target, dateKey)) {
            continue;
        }
        target[dateKey] = temperature;
    }
}

/**
 * Finds the first calendar day without a valid temperature in a date range.
 * @param {Object} dataByDate - Date-keyed temperature collection.
 * @param {Date} start - First date to inspect.
 * @param {Date} end - Last date to inspect.
 * @returns {Date|null} - The first missing date, or null when the range is complete.
 */
export function findFirstMissingTemperatureDate(dataByDate, start, end) {
    if (!isValidDate(start) || !isValidDate(end) || start > end) {
        return null;
    }

    const current = new Date(start);
    current.setHours(0, 0, 0, 0);
    const last = new Date(end);
    last.setHours(0, 0, 0, 0);
    while (current <= last) {
        if (!Object.prototype.hasOwnProperty.call(dataByDate, formatDateLocal(current))) {
            return new Date(current);
        }
        current.setDate(current.getDate() + 1);
    }
    return null;
}

/**
 * Retrieves cached data from a cache store or localStorage based on the provided key.
 * @param {string} key - The key to retrieve.
 * @param {Object|null} cacheStore - Optional cache store with get/set methods.
 * @returns {Object|null} - The parsed data if present, otherwise null.
 */
export function getCachedData(key, cacheStore = null, maxAgeMs = null, now = Date.now()) {
    let cached;
    if (cacheStore) {
        cached = cacheStore.get(key);
    } else {
        cached = localStorage.getItem(key);
    }
    if (!cached) {
        return null;
    }
    if (!cacheStore) {
        try {
            cached = JSON.parse(cached);
        } catch {
            console.warn('[dataService.js] Invalid JSON in weather cache, clearing entry.');
            localStorage.removeItem(key);
            return null;
        }
    }

    if (cached?.cacheEntryVersion === CACHE_ENTRY_VERSION) {
        const isExpired = Number.isFinite(maxAgeMs) && (
            !Number.isFinite(cached.cachedAt)
            || now - cached.cachedAt >= maxAgeMs
        );
        if (isExpired) {
            if (cacheStore) {
                cacheStore.remove(key);
            } else {
                localStorage.removeItem(key);
            }
            return null;
        }
        return cached.data;
    }

    if (Number.isFinite(maxAgeMs)) {
        if (cacheStore) {
            cacheStore.remove(key);
        } else {
            localStorage.removeItem(key);
        }
        return null;
    }
    return cached;
}

/**
 * Stores data in a cache store or localStorage under the provided key.
 * @param {string} key - The key under which to store the data.
 * @param {Object} data - The data to store.
 * @param {Object|null} cacheStore - Optional cache store with get/set methods.
 */
export function setCachedData(key, data, cacheStore = null, cachedAt = null) {
    const storedValue = Number.isFinite(cachedAt)
        ? { cacheEntryVersion: CACHE_ENTRY_VERSION, cachedAt, data }
        : data;
    if (cacheStore) {
        cacheStore.set(key, storedValue);
        return;
    }
    localStorage.setItem(key, JSON.stringify(storedValue));
}

function weatherPrefix(type, lat, lon, variable) {
    const { latitude, longitude } = weatherPoint(lat, lon);
    return `${type}${variable === 'temperature_2m_min' ? '_min' : ''}_${latitude}_${longitude}_`;
}

// Older versions saved a separate January-to-selection response for each click.
// Reuse the longest fresh range and discard redundant prefixes in one storage write.
export function cachedArchiveEnd(lat, lon, start, requiredEnd, cacheStore, variable) {
    if (typeof cacheStore?.keys !== 'function') return null;
    const prefix = weatherPrefix('historical', lat, lon, variable) + formatDateLocal(start) + '_';
    const keys = [...cacheStore.keys()].filter(key => key.startsWith(prefix)).sort();
    const now = Date.now();
    const key = keys.reverse().find(candidate => {
        const entry = cacheStore.get(candidate);
        return entry?.cacheEntryVersion === CACHE_ENTRY_VERSION && Number.isFinite(entry.cachedAt)
            && now - entry.cachedAt < CURRENT_YEAR_CACHE_MAX_AGE_MS;
    });
    if (!key) return null;
    const end = parseDateStringLocal(key.slice(prefix.length));
    if (!end || end < requiredEnd || end.getFullYear() !== start.getFullYear()) return null;

    if (keys.length > 1) {
        const daily = cacheStore.get(key).data?.daily;
        if (Array.isArray(daily?.time) && Array.isArray(daily[variable])) {
            // A missing value at the end must not invalidate an older complete prefix.
            const cursor = new Date(start);
            for (let i = 0; i < daily.time.length; i++) {
                if (daily.time[i] !== formatDateLocal(cursor) || !Number.isFinite(daily[variable][i])) break;
                cursor.setDate(cursor.getDate() + 1);
            }
            const firstMissing = prefix + formatDateLocal(cursor);
            const redundant = keys.filter(other => other < key && other < firstMissing);
            if (redundant.length) cacheStore.remove(...redundant);
        }
    }
    return end;
}

// Share the network response, never the owning location's persistent cache.
const pendingDownloads = new Map();

async function downloadWeather(url, request) {
    debugWeather('weather.request', request);
    const response = await fetchWithTimeout(url);
    const status = response.status;
    if (!response.ok) {
        const error = new OpenMeteoError(`Open-Meteo error: ${status} ${response.statusText}`);
        if (request.type === 'historical' && status === 400) {
            // A rejected end_date can include a more restrictive server cutoff.
            // Keep the validated date only, never raw service error text.
            const body = await response.json().catch(() => null);
            const limit = typeof body?.reason === 'string'
                ? /'end_date' is out of allowed range from \d{4}-\d{2}-\d{2} to (\d{4}-\d{2}-\d{2})$/.exec(body.reason)
                : null;
            if (limit) error.archiveEnd = parseDateStringLocal(limit[1]);
        }
        error.status = status;
        throw error;
    }
    return { data: await response.json(), status };
}

// Keep cache identity, request coordinates and diagnostic metadata together.
async function loadWeather(type, lat, lon, start, end, cacheStore, variable, fullYear = false) {
    const { latitude, longitude } = weatherPoint(lat, lon);
    const from = formatDateLocal(start);
    const to = formatDateLocal(end);
    const historical = type === 'historical';
    const endpoint = historical
        ? 'https://archive-api.open-meteo.com/v1/era5'
        : 'https://api.open-meteo.com/v1/forecast';
    const range = fullYear ? start.getFullYear() : `${from}_${to}`;
    const key = weatherPrefix(type, lat, lon, variable) + range;
    const maxAge = historical ? CURRENT_YEAR_CACHE_MAX_AGE_MS : RECENT_CACHE_MAX_AGE_MS;
    const cached = getCachedData(key, cacheStore, fullYear ? null : maxAge);
    const request = {
        site: cacheStore?.locationId, type, variable, start: from, end: to,
        latitude, longitude, decimals: WEATHER_DECIMALS, cached: Boolean(cached)
    };
    let status;
    try {
        let data = cached;
        if (!cached) {
            const params = new URLSearchParams({
                latitude, longitude, start_date: from, end_date: to, daily: variable, timezone: 'Europe/Berlin'
            });
            const url = `${endpoint}?${params}`;
            if (!pendingDownloads.has(url)) {
                pendingDownloads.set(url, downloadWeather(url, request).finally(() => pendingDownloads.delete(url)));
            }
            ({ data, status } = await pendingDownloads.get(url));
        }
        ensureDailyData(data, cached ? type + '-cache' : type, variable);
        if (!cached && !getCachedData(key, cacheStore, fullYear ? null : maxAge)) {
            setCachedData(key, data, cacheStore, fullYear ? null : Date.now());
        }
        debugWeather('weather.result', request, data, status);
        return data;
    } catch (error) {
        debugWeather('weather.error', request, null, error?.status ?? status);
        if (isOpenMeteoError(error)) throw error;
        throw new OpenMeteoError('Open-Meteo request failed.', error);
    }
}

/**
 * Fetches historical data based on latitude, longitude, and date range.
 * Handles full-year caching for past years.
 *
 * @param {number} lat - Latitude.
 * @param {number} lon - Longitude.
 * @param {Date} start - Start date.
 * @param {Date} end - End date.
 * @returns {Promise<Object>} - The fetched historical data.
 * @param {Object|null} cacheStore - Location-owned weather cache.
 * @param {boolean} allowForecastFallback - Permit a same-day forecast for direct callers.
 * @param {string} variable - Daily mean or minimum; each has independent cache keys.
 */
export async function fetchHistoricalData(lat, lon, start, end, cacheStore = null, allowForecastFallback = true, variable = 'temperature_2m_mean') {
    validateTemperatureVariable(variable);
    // Validate Date objects
    if (!isValidDate(start) || !isValidDate(end)) {
        throw new Error("Invalid start or end date provided.");
    }
    if (
        start.getFullYear() < HISTORICAL_DATA_START_YEAR
        || end.getFullYear() < HISTORICAL_DATA_START_YEAR
    ) {
        throw new OpenMeteoError(
            `Historical weather data is available from ${HISTORICAL_DATA_START_YEAR}.`
        );
    }

    const now = new Date();
    const currentYear = now.getFullYear();
    const startYear = start.getFullYear();
    const endYear = end.getFullYear();

    // Handle full-year caching for past years
    if (startYear < currentYear) {
        if (startYear !== endYear) {
            throw new Error(
                "Cross-year historical requests are not supported. Use one year at a time."
            );
        }

        const data = await loadWeather(
            'historical', lat, lon, new Date(startYear, 0, 1),
            new Date(startYear, 11, 31), cacheStore, variable, true
        );
        return extractDateRangeFromYearData(data, start, end, variable);
    }

    try {
        return await loadWeather('historical', lat, lon, start, end, cacheStore, variable);
    } catch (error) {
        const today = new Date();
        today.setHours(0, 0, 0, 0);
        if (allowForecastFallback && start >= today && end >= today) {
            debugEvent('weather.fallback', { site: cacheStore?.locationId, variable });
            return fetchRecentData(lat, lon, start, end, cacheStore, variable);
        }
        throw error;
    }
}

/**
 * Extracts a specific date range from a full-year dataset.
 * @param {Object} yearData - The cached full-year data.
 * @param {Date} start - Start date for extraction.
 * @param {Date} end - End date for extraction.
 * @returns {Object} - The extracted data within the specified date range.
 */
function extractDateRangeFromYearData(yearData, start, end, variable) {
    const startStr = formatDateLocal(start);
    const endStr = formatDateLocal(end);
    const indices = yearData.daily.time.map((date, idx) =>
        date >= startStr && date <= endStr ? idx : null
    ).filter(idx => idx !== null);

    return {
        daily: {
            time: indices.map(idx => yearData.daily.time[idx]),
            [variable]: indices.map(idx => yearData.daily[variable][idx]),
        },
    };
}

/**
 * Fetches recent data (forecast) based on latitude, longitude, and date range.
 * @param {number} lat - Latitude.
 * @param {number} lon - Longitude.
 * @param {Date} start - Start date.
 * @param {Date} end - End date.
 * @returns {Promise<Object>} - The fetched recent data.
 * @param {Object|null} cacheStore - Location-owned weather cache.
 * @param {string} variable - Daily mean or minimum; each has independent cache keys.
 */
export async function fetchRecentData(lat, lon, start, end, cacheStore = null, variable = 'temperature_2m_mean') {
    validateTemperatureVariable(variable);
    // Validate Date objects
    if (!isValidDate(start) || !isValidDate(end)) {
        throw new Error("Invalid start or end date provided.");
    }

    return loadWeather('recent', lat, lon, start, end, cacheStore, variable);
}
