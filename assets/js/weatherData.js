/**
 * @module weatherData
 * Provides the shared historical and forecast merge path used by all views.
 */

import { debugEvent } from "./debug.js";
import { formatDateLocal } from "./utils.js";
import {
  cachedArchiveEnd,
  fetchHistoricalData,
  fetchRecentData,
  findFirstMissingTemperatureDate,
  mergeValidDailyTemperatures,
  OpenMeteoError
} from "./dataService.js";

/**
 * Fetch and merge valid temperatures for a date range.
 * Forecast values fill gaps without replacing valid historical measurements.
 * @param {number} lat - Latitude.
 * @param {number} lon - Longitude.
 * @param {Date} fetchStartDate - First historical date to request.
 * @param {Date} endDate - Last date to request.
 * @param {Date} recentStartDate - First date eligible for forecast repair.
 * @param {Object|null} cacheStore - Optional location-owned cache store.
 * @param {Date} today - Current local date, injectable for deterministic tests.
 * @param {string} variable - Daily mean or minimum temperature field.
 * @returns {Promise<{allDates: string[], allTemps: number[], provisional: boolean}>} Sorted data with forecast provenance.
 */
export async function fetchMergedWeatherData(
  lat,
  lon,
  fetchStartDate,
  endDate,
  recentStartDate,
  cacheStore = null,
  today = new Date(),
  variable = 'temperature_2m_mean'
) {
  const dataByDate = {};
  const localToday = new Date(today);
  localToday.setHours(0, 0, 0, 0);
  // Open-Meteo's archive can still be on yesterday's date after local midnight.
  // Convert the UTC calendar day to a local date, without shifting the requested days.
  const utcDay = new Date(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate());
  // Use one year-to-date cache entry while stepping through the current year.
  // Only the selected window can enter the forecast repair and calculation below.
  const currentYear = fetchStartDate.getFullYear() === localToday.getFullYear();
  const archiveStart = currentYear ? new Date(localToday.getFullYear(), 0, 1) : fetchStartDate;
  const requiredEnd = new Date(Math.min(utcDay, endDate));
  const cachedEnd = currentYear && cachedArchiveEnd(lat, lon, archiveStart, requiredEnd, cacheStore, variable);
  const archiveEnd = currentYear ? cachedEnd || new Date(Math.min(utcDay, localToday)) : requiredEnd;
  const loadArchive = end => fetchHistoricalData(
    lat, lon, archiveStart, end, cacheStore, false, variable
  );

  let historicalData;
  if (fetchStartDate <= archiveEnd) {
    try {
      historicalData = await loadArchive(archiveEnd);
    } catch (error) {
      // Retry at most once, and only if the service supplied a shorter range.
      if (error.archiveEnd && error.archiveEnd < archiveEnd && error.archiveEnd >= fetchStartDate) {
        historicalData = await loadArchive(error.archiveEnd);
      } else if (endDate < localToday || fetchStartDate < recentStartDate) {
        throw error;
      }
    }
  }

  if (historicalData?.daily) {
    mergeValidDailyTemperatures(dataByDate, historicalData, true, variable);
  }

  // Only repair gaps inside the recent window. Never send the entire year
  // to the forecast endpoint after an archive failure.
  const recentOptions = variable === 'temperature_2m_mean' ? [] : [variable];
  const repairStart = new Date(Math.max(fetchStartDate, recentStartDate));
  let missing = findFirstMissingTemperatureDate(dataByDate, repairStart, endDate);
  const provisional = missing !== null;
  while (missing) {
    const gapEnd = new Date(missing);
    const next = new Date(missing);
    next.setDate(next.getDate() + 1);
    while (next <= endDate && !Object.hasOwn(dataByDate, formatDateLocal(next))) {
      gapEnd.setTime(next.getTime());
      next.setDate(next.getDate() + 1);
    }
    debugEvent('weather.repair', {
      site: cacheStore?.locationId, variable, start: formatDateLocal(missing), end: formatDateLocal(gapEnd)
    });
    const recentData = await fetchRecentData(lat, lon, missing, gapEnd, cacheStore, ...recentOptions);
    if (recentData?.daily) {
      mergeValidDailyTemperatures(dataByDate, recentData, false, variable);
    }
    missing = findFirstMissingTemperatureDate(dataByDate, next, endDate);
  }

  const unresolvedDate = findFirstMissingTemperatureDate(dataByDate, fetchStartDate, endDate);
  if (unresolvedDate) {
    debugEvent('weather.incomplete', {
      site: cacheStore?.locationId, variable, date: formatDateLocal(unresolvedDate)
    });
    throw new OpenMeteoError(
      `Open-Meteo returned incomplete weather data from ${formatDateLocal(unresolvedDate)}.`
    );
  }

  const first = formatDateLocal(fetchStartDate);
  const last = formatDateLocal(endDate);
  const allDates = Object.keys(dataByDate).filter(date => date >= first && date <= last).sort();
  return {
    allDates,
    provisional,
    allTemps: allDates.map((date) => dataByDate[date])
  };
}
