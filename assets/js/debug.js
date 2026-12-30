/**
 * Local, opt-in diagnostics. Use only constant event names and explicit
 * technical fields. Never include request URLs, labels, addresses or errors.
 */
import { VERSION } from './version.js';

const enabledKey = 'beelotDebugEnabled';
const logKey = 'beelotDebugLog';
const maxEntries = 256;
const maxChars = 128 * 1024;
const page = Date.now();
const grids = new Map();
const points = new Map();

export function debugEnabled() {
  try {
    return localStorage.getItem(enabledKey) === 'true';
  } catch {
    return false;
  }
}

export function setDebugEnabled(enabled) {
  try {
    if (enabled) {
      localStorage.setItem(enabledKey, 'true');
      debugEvent('debug.enabled');
    } else {
      localStorage.removeItem(enabledKey);
      grids.clear();
      points.clear();
    }
    return true;
  } catch {
    return false;
  }
}

export function readDebugLog() {
  try {
    const raw = localStorage.getItem(logKey);
    if (!raw || raw.length > maxChars) return [];
    const entries = JSON.parse(raw);
    return Array.isArray(entries) ? entries.slice(-maxEntries).filter(entry =>
      entry && typeof entry.event === 'string' && Number.isFinite(entry.page)
      && typeof entry.time === 'string' && typeof entry.version === 'string'
    ) : [];
  } catch {
    return [];
  }
}

export function clearDebugLog() {
  localStorage.removeItem(logKey);
}

export function debugEvent(event, fields = {}) {
  if (!debugEnabled()) return;
  try {
    const record = { time: new Date().toISOString(), version: VERSION, page, event, ...fields };
    const entries = readDebugLog().slice(1 - maxEntries);
    entries.push(record);
    let json = JSON.stringify(entries);
    while (json.length > maxChars && entries.length > 1) {
      entries.shift();
      json = JSON.stringify(entries);
    }
    if (json.length <= maxChars) localStorage.setItem(logKey, json);
  } catch {
    // Never evict weather data or interrupt a calculation to save diagnostics.
    console.warn('[debug] Could not store diagnostic event.');
  }
}

// Assign page-local numbers so identical points and grid cells are recognisable
// in the export without persisting either coordinate pair in the log.
function pointNumber(map, lat, lon) {
  const key = `${lat},${lon}`;
  if (!map.has(key)) map.set(key, map.size + 1);
  return map.get(key);
}

export function debugWeather(event, request, data, status) {
  if (!debugEnabled()) return;
  const { latitude, longitude, ...details } = request;
  details.point = pointNumber(points, latitude, longitude);
  if (Number.isFinite(status)) details.status = status;
  if (Number.isFinite(data?.latitude) && Number.isFinite(data?.longitude)) {
    details.grid = pointNumber(grids, data.latitude, data.longitude);
  }
  if (Number.isFinite(data?.elevation)) details.elevation = data.elevation;
  if (data?.daily) {
    details.days = data.daily.time.length;
    details.valid = data.daily[details.variable].filter(Number.isFinite).length;
  }
  debugEvent(event, details);
}

export function debugGts(site, dates, temperatures, results) {
  if (!debugEnabled() || !results.length) return;
  // The merged weather series has one entry per consecutive calendar day.
  debugEvent('gts.result', {
    site, start: dates[0], end: dates.at(-1), temperatures, total: results.at(-1).gts
  });
}
