/**
 * @module main
 * Handles event listeners and initial setup
 */

import {
  ortInput,
  datumInput,
  zeitraumSelect,
  berechnenBtn,
  ortKarteBtn,
  mapCloseBtn,
  mapSaveBtn,
  datumPlusBtn,
  datumMinusBtn,
  datumHeuteBtn,
  toggleGtsPlotBtn,
  gtsPlotContainer,
  exportGtsPlotBtn,
  exportComparisonPlotBtn,
  gtsExportFormatSelect,
  toggleTempPlotBtn,
  tempPlotContainer,
  exportTemperaturePlotBtn,
  temperatureExportFormatSelect,
  gtsRangeInputs,
  gtsColorInputs,
  initOrUpdateMap,
  locationNameOutput,
  locationTabsContainer,
  locationPanel,
  saveMapSelection
} from './ui.js';

import { PlotUpdater } from './plotUpdater.js';
import { loadPredictionSettings, savePredictionSettings, PREDICTION_SETTINGS_KEY } from './predictionSettings.js';
import { WINTER_TREATMENT_SETTINGS_KEY } from './winterTreatment.js';
import { plotComparisonData } from './charts.js';
import { calculateGTS, computeStartDate } from './logic.js';
import {
  HISTORICAL_DATA_START_YEAR,
  isOpenMeteoError
} from './dataService.js';
import {
  fetchWithTimeout,
  formatDateLocal,
  formatDayMonth,
  parseDateStringLocal,
  shiftDateStringByDays
} from './utils.js';
import { fetchMergedWeatherData } from './weatherData.js';
import {
  createLocationActionButton,
  getNextTabTarget
} from './locationTabNavigation.js';
import { createTooltipGate } from './tooltipFrequency.js';
import { shouldSwitchLocation } from './locationSwitching.js';
import { blocksGlobalShortcut } from './keyboardShortcuts.js';
import { createLatestRequestGuard } from './latestRequest.js';
import { containDialogFocus } from './dialogFocus.js';
import { downloadPlotData } from './plotExport.js';
import {
  clearServiceFailure,
  getServiceMessage,
  hasServiceFailure,
  reportServiceFailure,
  SERVICE_IDS,
  ServiceUnavailableError
} from './externalServiceStatus.js';
import {
  buildAddressQueries,
  buildCanonicalAddressFromResult,
  collectPhotonSettlementCandidates,
  collectSettlementCandidates,
  getCountryCodeForCountryName,
  normalizeAddressFormData,
  pickBestSearchResult
} from './addressNormalization.js';
import {
  createLocationEntry,
  createWeatherCacheStore,
  deleteLocationEntry,
  formatCoordinates,
  getActiveLocation,
  getActiveLocationId,
  getLocationById,
  getLocationsInOrder,
  renameLocation,
  setActiveLocation,
  updateLocation
} from './locationStore.js';

/**
 * Helper: get local "today" in YYYY-MM-DD format
 */
function getLocalTodayString() {
  return formatDateLocal(new Date());
}

/**
 * Dynamically updates the #zeitraum select options so that we never select
 * beyond the year change. Preserves the user's previous selection if it's still available.
 */
function updateZeitraumSelect() {
  if (!datumInput) return; // if there's no date input, skip

  const datumVal = datumInput.value;
  if (!datumVal) return; // if there's no date yet, do nothing

  const selectedDate = parseDateStringLocal(datumVal);
  if (!selectedDate) return;
  const year = selectedDate.getFullYear();
  const diffDays = Math.floor((
    Date.UTC(year, selectedDate.getMonth(), selectedDate.getDate())
    - Date.UTC(year, 0, 1)
  ) / 86400000);

  // Store current selection before clearing
  const previousSelection = zeitraumSelect.value;

  // Clear out existing options
  while (zeitraumSelect.firstChild) {
    zeitraumSelect.removeChild(zeitraumSelect.firstChild);
  }

  // We'll always allow "Seit Jahresanfang"
  const optYTD = new Option("Seit Jahresanfang", "ytd", false, false);
  zeitraumSelect.add(optYTD);

  // If we are >= 7 days into the year
  if (diffDays >= 7) {
    const opt7 = new Option("1 Woche", "7", false, false);
    zeitraumSelect.add(opt7);
  }
  // If we are >= 14 days into the year
  if (diffDays >= 14) {
    const opt14 = new Option("2 Wochen", "14", false, false);
    zeitraumSelect.add(opt14);
  }
  // If we are >= 28 days into the year
  if (diffDays >= 28) {
    const opt28 = new Option("4 Wochen", "28", false, false);
    zeitraumSelect.add(opt28);
  }

  // Determine if previous selection is still available
  const optionsValues = Array.from(zeitraumSelect.options).map(opt => opt.value);
  if (optionsValues.includes(previousSelection)) {
    zeitraumSelect.value = previousSelection;
  } else {
    zeitraumSelect.value = "ytd";
  }
}

// We'll hold a reference to our PlotUpdater instance here
let plotUpdater = null;
let ergebnisTextEl = null;
// Also track the multi-year toggle
let gtsYearRange = 1;
let gtsRange20Active = false;
let gtsColorScheme = "queen";
let showMinimumTemps = false;
let minimumTempsManuallyChanged = false;
let lastNarrowLayout = null;
let comparisonActive = false;
let refreshTabTooltips = () => {};
const comparisonRequestGuard = createLatestRequestGuard();
const REGULAR_GTS_RANGES = new Set([1, 5, 10]);
const GTS_RANGE_20 = 20;
const COMPARISON_COLORS = ["red", "orange", "gold", "green", "cyan", "blue", "magenta"];
const OPEN_METEO_SOURCE = "open-meteo-weather";
const NOMINATIM_FORWARD_SOURCE = "nominatim-forward";
const PHOTON_FORWARD_SOURCE = "photon-forward";
const ADDRESS_SUGGESTION_KEY = "beelotAddressSuggestion";
const DEFAULT_ADDRESS_ZOOM = 12;
const DEFAULT_ADDRESS_VIEWPORT_METERS = 1000;
const ADDRESS_DEBUG_ENABLED = false;
const addressDebugEntries = [];

function logAddressDebug(message, payload = null) {
  if (!ADDRESS_DEBUG_ENABLED) {
    return;
  }
  const entry = {
    timestamp: new Date().toISOString(),
    message,
    payload
  };
  addressDebugEntries.push(entry);
  if (addressDebugEntries.length > 300) {
    addressDebugEntries.splice(0, addressDebugEntries.length - 300);
  }
  if (payload === null) {
    console.log(`[DEBUG address] ${message}`);
    return;
  }
  console.log(`[DEBUG address] ${message}`, payload);
}

function loadAddressSuggestion() {
  try {
    const stored = localStorage.getItem(ADDRESS_SUGGESTION_KEY);
    if (!stored) {
      return normalizeAddressFormData();
    }
    return normalizeAddressFormData(JSON.parse(stored));
  } catch {
    return normalizeAddressFormData();
  }
}

function persistAddressSuggestion(addressData) {
  try {
    localStorage.setItem(ADDRESS_SUGGESTION_KEY, JSON.stringify(normalizeAddressFormData(addressData)));
  } catch (error) {
    console.warn("[address] Failed to persist address suggestion.", error);
  }
}

function getSuggestedAddressForActiveLocation() {
  const location = getActiveLocation();
  const fallback = loadAddressSuggestion();
  if (!location || !location.ui || !location.ui.address) {
    return fallback;
  }
  const perLocation = normalizeAddressFormData(location.ui.address);
  const hasLocationAddress = Boolean(perLocation.street || perLocation.city || perLocation.country);
  if (!hasLocationAddress || (perLocation.country === "Deutschland" && !perLocation.street && !perLocation.city)) {
    return fallback;
  }
  return perLocation;
}

function normalizeGeoToken(value) {
  return String(value || "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/ß/g, "ss")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

function citiesLikelyMatch(left, right) {
  const leftToken = normalizeGeoToken(left);
  const rightToken = normalizeGeoToken(right);
  if (!leftToken || !rightToken) {
    return false;
  }
  if (leftToken === rightToken) {
    return true;
  }
  const leftNoSpace = leftToken.replace(/\s+/g, "");
  const rightNoSpace = rightToken.replace(/\s+/g, "");
  return leftNoSpace === rightNoSpace;
}

function settlementCandidateMatchesQuery(candidate, queryCity) {
  if (citiesLikelyMatch(candidate?.normalized?.city, queryCity)) {
    return true;
  }
  const labelHead = String(candidate?.label || "").split(",")[0].trim();
  return citiesLikelyMatch(labelHead, queryCity);
}

async function geocodeAddress({ street, city, country, forcedSettlement = null }) {
  const normalized = normalizeAddressFormData({ street, city, country });
  if (!normalized.city) {
    throw new Error("Bitte gib mindestens einen Ort an.");
  }
  logAddressDebug("geocodeAddress start", { normalized });

  const queries = buildAddressQueries(normalized);
  const requireSettlement = !normalized.street;
  const countryCode = getCountryCodeForCountryName(normalized.country);
  logAddressDebug("address queries generated", {
    requireSettlement,
    countryCode,
    queries
  });
  let first = null;
  let ambiguity = null;
  let photonSettlementCandidates = null;
  const normalizedForcedSettlement = forcedSettlement
    && Number.isFinite(forcedSettlement.lat)
    && Number.isFinite(forcedSettlement.lon)
    ? {
      lat: forcedSettlement.lat,
      lon: forcedSettlement.lon,
      label: forcedSettlement.label,
      normalized: normalizeAddressFormData({
        street: normalized.street,
        city: forcedSettlement.normalized?.city || normalized.city,
        country: forcedSettlement.normalized?.country || normalized.country
      })
    }
    : null;

  const fetchNominatimForQuery = async (
    query,
    {
      cityForStructuredQuery = null,
      streetForStructuredQuery = null,
      limitOverride = null,
      viewbox = null,
      bounded = false
    } = {}
  ) => {
    const defaultLimit = requireSettlement ? "20" : "1";
    const params = new URLSearchParams({
      q: query,
      format: "jsonv2",
      limit: limitOverride || defaultLimit,
      addressdetails: "1",
      email: "info.beelot@gmail.com"
    });
    if (countryCode) {
      params.set("countrycodes", countryCode);
    }
    if (viewbox) {
      params.set("viewbox", viewbox);
      if (bounded) {
        params.set("bounded", "1");
      }
    }
    if (streetForStructuredQuery && cityForStructuredQuery) {
      params.delete("q");
      params.set("street", streetForStructuredQuery);
      params.set("city", cityForStructuredQuery);
      params.set("country", normalized.country);
    } else if (cityForStructuredQuery) {
      params.delete("q");
      params.set("city", cityForStructuredQuery);
      params.set("country", normalized.country);
    }

    let results;
    try {
      const response = await fetchWithTimeout(`https://nominatim.openstreetmap.org/search?${params.toString()}`, {
        headers: {
          "Accept-Language": "de"
        }
      });

      if (!response.ok) {
        throw new Error(`HTTP ${response.status} ${response.statusText}`.trim());
      }

      results = await response.json();
      if (!Array.isArray(results)) {
        throw new Error("Invalid Nominatim response.");
      }
      clearServiceFailure(NOMINATIM_FORWARD_SOURCE);
    } catch (error) {
      reportServiceFailure(SERVICE_IDS.NOMINATIM, NOMINATIM_FORWARD_SOURCE);
      throw new ServiceUnavailableError(SERVICE_IDS.NOMINATIM, error);
    }
    logAddressDebug("nominatim response", {
      query,
      streetForStructuredQuery,
      cityForStructuredQuery,
      count: Array.isArray(results) ? results.length : 0,
      sample: Array.isArray(results)
        ? results.slice(0, 5).map((entry) => ({
          name: entry.name,
          display_name: entry.display_name,
          addresstype: entry.addresstype,
          type: entry.type,
          category: entry.category
        }))
        : []
    });
    return Array.isArray(results) ? results : [];
  };

  const mergeSettlementChoices = (baseChoices, extraChoices) => {
    const unique = new Map();
    [...baseChoices, ...extraChoices].forEach((candidate) => {
      if (!candidate || !Number.isFinite(candidate.lat) || !Number.isFinite(candidate.lon)) {
        return;
      }
      const normalizedCity = String(candidate.normalized?.city || "").trim().toLowerCase();
      const key = `${candidate.lat.toFixed(6)}|${candidate.lon.toFixed(6)}|${normalizedCity}`;
      if (unique.has(key)) {
        return;
      }
      unique.set(key, candidate);
    });
    return Array.from(unique.values());
  };

  const levenshteinDistance = (left, right) => {
    const a = left.toLowerCase();
    const b = right.toLowerCase();
    const rows = a.length + 1;
    const cols = b.length + 1;
    const matrix = Array.from({ length: rows }, () => new Array(cols).fill(0));

    for (let i = 0; i < rows; i += 1) {
      matrix[i][0] = i;
    }
    for (let j = 0; j < cols; j += 1) {
      matrix[0][j] = j;
    }

    for (let i = 1; i < rows; i += 1) {
      for (let j = 1; j < cols; j += 1) {
        const cost = a[i - 1] === b[j - 1] ? 0 : 1;
        matrix[i][j] = Math.min(
          matrix[i - 1][j] + 1,
          matrix[i][j - 1] + 1,
          matrix[i - 1][j - 1] + cost
        );
      }
    }

    return matrix[rows - 1][cols - 1];
  };

  const fetchPhotonSettlementCandidates = async () => {
    if (Array.isArray(photonSettlementCandidates)) {
      return photonSettlementCandidates;
    }
    logAddressDebug("photon fallback start", {
      city: normalized.city,
      country: normalized.country,
      countryCode
    });
    const params = new URLSearchParams({
      q: `${normalized.city}, ${normalized.country}`,
      lang: "de",
      limit: "10"
    });
    try {
      const response = await fetchWithTimeout(`https://photon.komoot.io/api/?${params.toString()}`);
      if (!response.ok) {
        throw new Error(`HTTP ${response.status} ${response.statusText}`.trim());
      }

      const payload = await response.json();
      if (!Array.isArray(payload?.features)) {
        throw new Error("Invalid Photon response.");
      }
      clearServiceFailure(PHOTON_FORWARD_SOURCE);
      const features = payload.features;
      logAddressDebug("photon response", {
        featureCount: features.length,
        sample: features.slice(0, 10).map((feature) => ({
          name: feature?.properties?.name,
          type: feature?.properties?.type,
          country: feature?.properties?.country,
          countrycode: feature?.properties?.countrycode
        }))
      });
      photonSettlementCandidates = collectPhotonSettlementCandidates(features, normalized, countryCode);
      logAddressDebug("photon settlement candidates", {
        count: photonSettlementCandidates.length,
        labels: photonSettlementCandidates.slice(0, 15).map((entry) => entry.label)
      });
      return photonSettlementCandidates;
    } catch {
      reportServiceFailure(SERVICE_IDS.PHOTON, PHOTON_FORWARD_SOURCE);
      photonSettlementCandidates = [];
      return photonSettlementCandidates;
    }
  };

  const fetchPhotonSettlementFallback = async () => {
    const candidates = await fetchPhotonSettlementCandidates();
    if (candidates.length === 0) {
      return null;
    }

    let bestCandidate = null;
    let bestScore = Number.POSITIVE_INFINITY;

    candidates.forEach((candidate) => {
      const cityName = String(candidate?.normalized?.city || "").trim();
      if (!cityName) {
        return;
      }
      const score = levenshteinDistance(normalized.city, cityName);
      if (score < bestScore) {
        bestScore = score;
        bestCandidate = candidate;
      }
    });

    if (!bestCandidate) {
      return null;
    }
    logAddressDebug("photon fallback selected", {
      label: bestCandidate.label,
      normalized: bestCandidate.normalized,
      lat: bestCandidate.lat,
      lon: bestCandidate.lon
    });
    return {
      lat: bestCandidate.lat,
      lon: bestCandidate.lon,
      source: "photon-fallback",
      label: bestCandidate.label,
      normalized: bestCandidate.normalized
    };
  };

  const buildSettlementCenterResult = (settlementCandidate) => {
    const settlementAddress = normalizeAddressFormData({
      // Street was not found for the selected settlement; persist an empty street field.
      street: "",
      city: settlementCandidate.normalized?.city || normalized.city,
      country: settlementCandidate.normalized?.country || normalized.country
    });
    return {
      lat: settlementCandidate.lat,
      lon: settlementCandidate.lon,
      source: "settlement-center",
      label: settlementCandidate.label || `${settlementAddress.city}, ${settlementAddress.country}`,
      normalized: settlementAddress
    };
  };

  const fetchStreetCandidateInSettlement = async (settlementCandidate) => {
    const settlementAddress = normalizeAddressFormData({
      street: normalized.street,
      city: settlementCandidate.normalized?.city || normalized.city,
      country: settlementCandidate.normalized?.country || normalized.country
    });
    const cosLat = Math.cos((settlementCandidate.lat * Math.PI) / 180);
    const latDelta = 0.18;
    const lonDelta = Math.abs(cosLat) < 1e-6 ? latDelta : latDelta / Math.abs(cosLat);
    const west = settlementCandidate.lon - lonDelta;
    const east = settlementCandidate.lon + lonDelta;
    const north = settlementCandidate.lat + latDelta;
    const south = settlementCandidate.lat - latDelta;
    const viewbox = `${west},${north},${east},${south}`;
    const query = `${settlementAddress.street}, ${settlementAddress.city}, ${settlementAddress.country}`;
    const results = await fetchNominatimForQuery(query, {
      streetForStructuredQuery: settlementAddress.street,
      cityForStructuredQuery: settlementAddress.city,
      limitOverride: "8",
      viewbox,
      bounded: true
    });
    const resultBelongsToSettlement = (entry, settlementCity) => {
      if (!entry || typeof entry !== "object") {
        return false;
      }
      const address = entry.address && typeof entry.address === "object" ? entry.address : {};
      const cityFields = [
        address.city,
        address.town,
        address.municipality,
        address.village,
        address.city_district,
        address.suburb,
        address.borough,
        address.hamlet,
        address.county
      ];
      if (cityFields.some((field) => citiesLikelyMatch(field, settlementCity))) {
        return true;
      }
      const canonical = buildCanonicalAddressFromResult(entry, settlementAddress);
      return citiesLikelyMatch(canonical.city, settlementCity);
    };
    const cityFiltered = results.filter((entry) => {
      return resultBelongsToSettlement(entry, settlementAddress.city);
    });
    logAddressDebug("street candidates in settlement", {
      settlement: settlementCandidate.label,
      query,
      viewbox,
      totalResults: results.length,
      cityFilteredResults: cityFiltered.length,
      filteredSample: cityFiltered.slice(0, 5).map((entry) => ({
        display_name: entry.display_name,
        addresstype: entry.addresstype,
        type: entry.type,
        category: entry.category
      }))
    });

    const candidate = pickBestSearchResult(cityFiltered, false);
    if (!candidate) {
      return null;
    }
    const lat = parseFloat(candidate.lat);
    const lon = parseFloat(candidate.lon);
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) {
      return null;
    }
    const canonical = buildCanonicalAddressFromResult(candidate, settlementAddress);
    return {
      lat,
      lon,
      source: "nominatim-street",
      label: candidate.display_name || `${settlementAddress.street}, ${settlementAddress.city}, ${settlementAddress.country}`,
      normalized: normalizeAddressFormData({
        street: settlementAddress.street,
        city: settlementAddress.city,
        country: canonical.country || settlementAddress.country
      })
    };
  };

  const fetchSettlementCandidatesForCity = async (queryCity) => {
    const cityQuery = `${queryCity}, ${normalized.country}`;
    const results = await fetchNominatimForQuery(cityQuery, {
      cityForStructuredQuery: queryCity,
      limitOverride: "20"
    });
    const allCandidates = collectSettlementCandidates(results, {
      street: "",
      city: queryCity,
      country: normalized.country
    });
    const candidates = allCandidates.filter((entry) => settlementCandidateMatchesQuery(entry, queryCity));
    logAddressDebug("city settlement candidates", {
      queryCity,
      totalCount: allCandidates.length,
      count: candidates.length,
      labels: candidates.map((entry) => entry.label)
    });
    return candidates;
  };

  if (!requireSettlement) {
    let selectedSettlement = normalizedForcedSettlement;
    let settlementCandidates = normalizedForcedSettlement ? [normalizedForcedSettlement] : [];

    if (!selectedSettlement) {
      const cityQueries = buildAddressQueries({
        street: "",
        city: normalized.city,
        country: normalized.country
      });
      for (let i = 0; i < cityQueries.length; i += 1) {
        const query = cityQueries[i];
        const queryCity = query.split(",")[0]?.trim() || normalized.city;
        const candidates = await fetchSettlementCandidatesForCity(queryCity);
        if (candidates.length === 0) {
          continue;
        }
        settlementCandidates = candidates;
        if (i === 0 && settlementCandidates.length > 1) {
          const nominatimCount = settlementCandidates.length;
          const photonCandidates = await fetchPhotonSettlementCandidates();
          const filteredPhotonCandidates = photonCandidates.filter((entry) =>
            settlementCandidateMatchesQuery(entry, queryCity)
          );
          settlementCandidates = mergeSettlementChoices(settlementCandidates, filteredPhotonCandidates);
          logAddressDebug("street flow merged ambiguity options", {
            queryCity,
            nominatimCount,
            photonCount: filteredPhotonCandidates.length,
            mergedCount: settlementCandidates.length
          });
        }
        break;
      }

      if (settlementCandidates.length > 1) {
        ambiguity = settlementCandidates.map((entry) => ({
          ...entry,
          normalized: normalizeAddressFormData({
            street: normalized.street,
            city: entry.normalized?.city || normalized.city,
            country: entry.normalized?.country || normalized.country
          })
        }));
        logAddressDebug("street flow ambiguous settlements", {
          count: ambiguity.length,
          labels: ambiguity.map((entry) => entry.label)
        });
        return { ambiguous: ambiguity, normalized };
      }

      selectedSettlement = settlementCandidates[0] || null;
      if (!selectedSettlement) {
        const photonFallback = await fetchPhotonSettlementFallback();
        if (photonFallback) {
          selectedSettlement = {
            lat: photonFallback.lat,
            lon: photonFallback.lon,
            label: photonFallback.label,
            normalized: normalizeAddressFormData({
              street: normalized.street,
              city: photonFallback.normalized?.city || normalized.city,
              country: photonFallback.normalized?.country || normalized.country
            })
          };
        }
      }
    }

    if (selectedSettlement) {
      const streetCandidate = await fetchStreetCandidateInSettlement(selectedSettlement);
      if (streetCandidate) {
        return streetCandidate;
      }
      logAddressDebug("street missing in settlement, fallback to center", {
        settlement: selectedSettlement.label,
        city: selectedSettlement.normalized?.city,
        country: selectedSettlement.normalized?.country
      });
      return buildSettlementCenterResult(selectedSettlement);
    }
  }

  for (let i = 0; i < queries.length; i += 1) {
    const query = queries[i];
    const queryCity = query.split(",")[0]?.trim() || normalized.city;
    const results = await fetchNominatimForQuery(
      query,
      requireSettlement
        ? { cityForStructuredQuery: queryCity }
        : {}
    );

      if (requireSettlement) {
      const settlementCandidatesRaw = collectSettlementCandidates(results, {
        ...normalized,
        city: queryCity
      });
      const settlementCandidates = settlementCandidatesRaw.filter((entry) =>
        settlementCandidateMatchesQuery(entry, queryCity)
      );
      logAddressDebug("settlement candidates after filter", {
        query,
        queryCity,
        rawCount: settlementCandidatesRaw.length,
        count: settlementCandidates.length,
        candidates: settlementCandidates.map((entry) => ({
          label: entry.label,
          city: entry.normalized?.city,
          country: entry.normalized?.country,
          lat: entry.lat,
          lon: entry.lon
        }))
      });
      if (i === 0 && settlementCandidates.length > 1) {
        const photonCandidates = await fetchPhotonSettlementCandidates();
        const filteredPhotonCandidates = photonCandidates.filter((entry) =>
          settlementCandidateMatchesQuery(entry, queryCity)
        );
        ambiguity = mergeSettlementChoices(settlementCandidates, filteredPhotonCandidates);
        logAddressDebug("ambiguous settlement results found", {
          query,
          nominatimOptions: settlementCandidates.map((entry) => entry.label),
          photonOptions: filteredPhotonCandidates.map((entry) => entry.label),
          mergedOptions: ambiguity.map((entry) => entry.label)
        });
        break;
      }
      if (settlementCandidates.length === 1) {
        first = {
          lat: settlementCandidates[0].lat,
          lon: settlementCandidates[0].lon,
          source: "nominatim-settlement",
          label: settlementCandidates[0].label,
          normalized: settlementCandidates[0].normalized
        };
        logAddressDebug("single settlement candidate selected", {
          query,
          selected: settlementCandidates[0].label,
          lat: settlementCandidates[0].lat,
          lon: settlementCandidates[0].lon
        });
        break;
      }
      continue;
    }

    const cityFilteredResults = results.filter((entry) => {
      const canonical = buildCanonicalAddressFromResult(entry, normalized);
      return citiesLikelyMatch(canonical.city, normalized.city);
    });
    const candidate = pickBestSearchResult(cityFilteredResults, false);
    if (candidate) {
      first = candidate;
      logAddressDebug("direct nominatim candidate selected", {
        query,
        candidate: {
          name: candidate.name,
          display_name: candidate.display_name,
          addresstype: candidate.addresstype,
          type: candidate.type,
          category: candidate.category,
          lat: candidate.lat,
          lon: candidate.lon
        },
        filteredCount: cityFilteredResults.length
      });
      break;
    }
  }

  if (ambiguity) {
    logAddressDebug("returning ambiguity to UI", {
      options: ambiguity.map((entry) => entry.label)
    });
    return { ambiguous: ambiguity, normalized };
  }

  if (!first && requireSettlement) {
    const photonFallback = await fetchPhotonSettlementFallback();
    if (photonFallback) {
      return photonFallback;
    }
  }

  if (!first) {
    logAddressDebug("no candidate found after all strategies");
    throw new Error("Keine GPS-Koordinaten für diese Adresse gefunden.");
  }

  if (typeof first.lat === "number" && typeof first.lon === "number" && first.normalized) {
    logAddressDebug("resolved from structured object", {
      source: first.source || "unknown",
      lat: first.lat,
      lon: first.lon,
      normalized: first.normalized
    });
    return first;
  }

  const lat = parseFloat(first.lat);
  const lon = parseFloat(first.lon);
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) {
    throw new Error("Ungültige GPS-Daten von der Geocoding-Quelle.");
  }

  const canonical = buildCanonicalAddressFromResult(first, normalized);
  logAddressDebug("resolved from nominatim raw result", {
    lat,
    lon,
    canonical,
    raw: {
      name: first.name,
      display_name: first.display_name,
      addresstype: first.addresstype,
      type: first.type,
      category: first.category
    }
  });
  return { lat, lon, normalized: canonical };
}

function getSyncPayload() {
  const selectedDate = isSupportedHistoricalDate(datumInput.value)
    ? datumInput.value
    : getStoredOrTodayDateValue();
  return {
    selectedDate,
    zeitraum: zeitraumSelect.value,
    gtsYearRange: gtsYearRange,
    gtsRange20Active: gtsRange20Active,
    gtsColorScheme: gtsColorScheme,
    gtsPlotVisible: gtsPlotContainer.classList.contains("visible"),
    tempPlotVisible: tempPlotContainer.classList.contains("visible")
  };
}

function applySyncToAllLocations(payload) {
  getLocationsInOrder().forEach((location) => {
    updateLocation(location.id, (current) => {
      current.ui.selectedDate = payload.selectedDate;
      current.ui.zeitraum = payload.zeitraum;
      current.ui.gtsYearRange = payload.gtsYearRange;
      current.ui.gtsRange20Active = payload.gtsRange20Active;
      current.ui.gtsColorScheme = payload.gtsColorScheme;
      current.ui.gtsPlotVisible = payload.gtsPlotVisible;
      current.ui.tempPlotVisible = payload.tempPlotVisible;
    });
  });
}

function normalizeRegularGtsRange(rangeValue) {
  return REGULAR_GTS_RANGES.has(rangeValue) ? rangeValue : 1;
}

function getEffectiveGtsYearRange() {
  if (gtsColorScheme === "temperature" && gtsRange20Active) {
    return GTS_RANGE_20;
  }
  return gtsYearRange;
}

function updateGtsRangeVisibility() {
  const range20Label = document.getElementById("gts-range-20-label");
  if (!range20Label) {
    return;
  }
  range20Label.style.display = gtsColorScheme === "temperature" ? "flex" : "none";
}

function updateGtsRangeSelection() {
  gtsRangeInputs.forEach((input) => {
    const value = parseInt(input.value, 10);
    if (value === GTS_RANGE_20) {
      input.checked = gtsColorScheme === "temperature" && gtsRange20Active;
      return;
    }
    input.checked = value === gtsYearRange;
  });
}

function updateColorSchemeAvailability(rangeValue, isTwentyActive = false) {
  const lockToQueen = rangeValue === 1 && !isTwentyActive;
  gtsColorInputs.forEach((input) => {
    if (input.value === "queen") {
      input.disabled = false;
      return;
    }
    input.disabled = lockToQueen;
  });
  if (lockToQueen) {
    gtsColorScheme = "queen";
    gtsColorInputs.forEach((input) => {
      input.checked = input.value === "queen";
    });
    updateActiveLocationUiState({ gtsColorScheme });
  }
}
let confirmModalResolver = null;
let releaseConfirmModalFocus = null;

function confirmModal({ title, message, confirmText = "Löschen", cancelText = "Abbrechen" }) {
  const modal = document.getElementById("confirm-modal");
  const titleEl = document.getElementById("confirm-modal-title");
  const messageEl = document.getElementById("confirm-modal-message");
  const acceptBtn = document.getElementById("confirm-modal-accept");
  const cancelBtn = document.getElementById("confirm-modal-cancel");

  if (!modal || !titleEl || !messageEl || !acceptBtn || !cancelBtn) {
    return Promise.resolve(false);
  }

  titleEl.textContent = title;
  messageEl.textContent = message;
  acceptBtn.textContent = confirmText;
  cancelBtn.textContent = cancelText;

  modal.removeAttribute("inert");
  modal.classList.add("is-visible");
  modal.setAttribute("aria-hidden", "false");

  return new Promise((resolve) => {
    confirmModalResolver = resolve;
    releaseConfirmModalFocus = containDialogFocus(modal, {
      initialFocus: acceptBtn,
      onEscape: () => closeConfirmModal(false)
    });
  });
}

function closeConfirmModal(result) {
  const modal = document.getElementById("confirm-modal");
  if (!modal) {
    return;
  }
  modal.classList.remove("is-visible");
  modal.setAttribute("aria-hidden", "true");
  modal.setAttribute("inert", "");
  if (releaseConfirmModalFocus) {
    releaseConfirmModalFocus();
    releaseConfirmModalFocus = null;
  }
  if (confirmModalResolver) {
    confirmModalResolver(result);
    confirmModalResolver = null;
  }
}

/**
 * Show/hide the "Koordinaten:" line if a location is (not) chosen.
 */
function toggleCoordinatesLine() {
  const coordinatesLineEl = document.getElementById("coordinates-line");
  if (!coordinatesLineEl) return; // If index.html wasn't updated, just skip

  const activeLocation = getActiveLocation();
  if (!activeLocation || !activeLocation.coordinates) {
    coordinatesLineEl.style.display = "none";
  } else {
    coordinatesLineEl.style.display = "block";
  }
}

function updateActiveLocationUiState(partial) {
  const activeId = getActiveLocationId();
  if (!activeId) {
    return;
  }
  updateLocation(activeId, (location) => {
    location.ui = {
      ...location.ui,
      ...partial,
      map: {
        ...location.ui.map,
        ...(partial.map || {})
      }
    };
  });

  applySyncToAllLocations(getSyncPayload());
}

function updateAllLocationsUiState(partial) {
  getLocationsInOrder().forEach((location) => {
    updateLocation(location.id, (current) => {
      current.ui = {
        ...current.ui,
        ...partial,
        map: {
          ...current.ui.map,
          ...(partial.map || {})
        }
      };
    });
  });
}

function showWeatherServiceStatusMessage() {
  reportServiceFailure(SERVICE_IDS.OPEN_METEO, OPEN_METEO_SOURCE);
  const ergebnisTextEl = document.getElementById("ergebnis-text");
  if (ergebnisTextEl) {
    ergebnisTextEl.textContent = getServiceMessage(SERVICE_IDS.OPEN_METEO);
    ergebnisTextEl.classList.add("service-error-text");
  }
  const ergebnisSection = document.querySelector(".ergebnis-section");
  if (ergebnisSection && comparisonActive) {
    ergebnisSection.style.display = "";
  }
}

function clearWeatherServiceStatusMessage() {
  clearServiceFailure(OPEN_METEO_SOURCE);
  const ergebnisTextEl = document.getElementById("ergebnis-text");
  if (ergebnisTextEl) {
    ergebnisTextEl.classList.remove("service-error-text");
  }
  const ergebnisSection = document.querySelector(".ergebnis-section");
  if (ergebnisSection && comparisonActive) {
    ergebnisSection.style.display = "none";
  }
}

function setComparisonMode(enabled) {
  const sections = [
    document.querySelector(".eingabe-section"),
    document.querySelector(".ergebnis-section"),
    document.querySelector(".hinweis-section")
  ];
  sections.forEach((section) => {
    if (!section) {
      return;
    }
    if (section.classList.contains("ergebnis-section")) {
      section.style.display = enabled && !hasServiceFailure(OPEN_METEO_SOURCE) ? "none" : "";
      return;
    }
    section.style.display = enabled ? "none" : "";
  });

  const tempToggle = document.getElementById("toggle-temp-plot");
  if (tempToggle) {
    tempToggle.style.display = enabled ? "none" : "";
  }

  if (tempPlotContainer) {
    tempPlotContainer.style.display = enabled ? "none" : "";
    tempPlotContainer.classList.toggle("visible", !enabled && tempPlotContainer.classList.contains("visible"));
  }

  const gtsRangeFieldset = document.querySelector(".gts-range-group");
  if (gtsRangeFieldset) {
    gtsRangeFieldset.style.display = enabled ? "none" : "";
  }

  const gtsColorFieldset = document.querySelector(".gts-color-group");
  if (gtsColorFieldset) {
    gtsColorFieldset.style.display = enabled ? "none" : "";
  }

  const predictionControl = document.querySelector('.prediction-plot-control');
  if (predictionControl) predictionControl.hidden = enabled;

  const legendLabel = document.getElementById("legend-location-label");
  if (legendLabel) {
    legendLabel.style.display = enabled ? "none" : "";
  }

  if (toggleGtsPlotBtn) {
    toggleGtsPlotBtn.style.display = enabled ? "none" : "";
  }
  if (exportGtsPlotBtn) {
    exportGtsPlotBtn.hidden = enabled;
  }
  if (exportComparisonPlotBtn) {
    exportComparisonPlotBtn.hidden = !enabled;
  }
  if (gtsPlotContainer) {
    gtsPlotContainer.classList.toggle("visible", enabled || gtsPlotContainer.classList.contains("visible"));
  }
  updatePlotExpandedStates();
}

function isSupportedHistoricalDate(value) {
  const date = parseDateStringLocal(value);
  return date instanceof Date && date.getFullYear() >= HISTORICAL_DATA_START_YEAR;
}

function getStoredOrTodayDateValue() {
  const storedDate = getActiveLocation()?.ui?.selectedDate;
  return isSupportedHistoricalDate(storedDate) ? storedDate : getLocalTodayString();
}

function exportPlotData(canvasId, plotType, exportFormat) {
  const canvas = document.getElementById(canvasId);
  const chart = canvas ? Chart.getChart(canvas) : null;
  if (!chart || chart.beelotPlotType !== plotType) {
    window.alert("Die Diagrammdaten sind noch nicht verfügbar. Bitte versuche es erneut.");
    return;
  }
  try {
    downloadPlotData(chart, plotType, exportFormat);
  } catch (error) {
    console.error(`[plot-export] Failed to export ${plotType}.`, error);
    window.alert("Die Diagrammdaten konnten nicht exportiert werden.");
  }
}

async function buildComparisonSeriesForLocation(location, endDate, selection, updateStore = false) {
  if (!location || !location.coordinates) {
    return null;
  }
  const plotStartDate = computeStartDate(endDate, selection);
  const fetchStartDate = new Date(endDate.getFullYear(), 0, 1, 0, 0, 0, 0);
  let recentStartDate;
  if (endDate.getTime() - fetchStartDate.getTime() <= 30 * 86400000) {
    recentStartDate = new Date(fetchStartDate);
  } else {
    recentStartDate = new Date(endDate);
    recentStartDate.setDate(recentStartDate.getDate() - 30);
  }

  const cacheStore = createWeatherCacheStore(location.id);
  const { allDates, allTemps } = await fetchMergedWeatherData(
    location.coordinates.lat,
    location.coordinates.lon,
    fetchStartDate,
    endDate,
    recentStartDate,
    cacheStore
  );

  if (!allDates.length) {
    return null;
  }

  const gtsResults = calculateGTS(allDates, allTemps);
  const endOfDay = new Date(endDate);
  endOfDay.setHours(23, 59, 59, 999);
  const filteredResults = gtsResults.filter((entry) => {
    const d = parseDateStringLocal(entry.date);
    return d && d >= plotStartDate && d <= endOfDay;
  });
  if (filteredResults.length === 0) {
    return null;
  }

  if (updateStore) {
    updateLocation(location.id, (current) => {
      current.calculations.gtsResults = gtsResults;
      current.calculations.filteredResults = filteredResults;
      current.calculations.lastGtsKey = `${formatDateLocal(endDate)}|${selection}`;
    });
  }

  return {
    locationId: location.id,
    label: location.name,
    dates: filteredResults.map((entry) => entry.date),
    labels: filteredResults.map((entry) => formatDayMonth(entry.date)),
    values: filteredResults.map((entry) => entry.gts)
  };
}

async function renderComparisonPlot() {
  if (!comparisonActive) {
    return;
  }
  const renderGeneration = comparisonRequestGuard.start();
  try {
    const endDate = parseDateStringLocal(datumInput.value);
    if (
      !(endDate instanceof Date)
      || endDate.getFullYear() < HISTORICAL_DATA_START_YEAR
    ) {
      return;
    }
    const selection = zeitraumSelect.value;
    const locations = getLocationsInOrder();
    const seriesResults = await Promise.all(
      locations.map((location) => buildComparisonSeriesForLocation(location, endDate, selection, true))
    );
    if (!comparisonActive || !comparisonRequestGuard.isCurrent(renderGeneration)) {
      return;
    }

    const normalized = seriesResults.filter(Boolean);
    if (normalized.length === 0) {
      return;
    }

    const colorByLocation = new Map();
    locations.forEach((location, index) => {
      colorByLocation.set(location.id, COMPARISON_COLORS[index % COMPARISON_COLORS.length]);
    });

    const masterLabels = normalized[0].labels;
    const masterLabelIndex = new Map(masterLabels.map((label, idx) => [label, idx]));
    const series = normalized.map((entry) => {
      const values = new Array(masterLabels.length).fill(null);
      entry.labels.forEach((label, idx) => {
        const masterIndex = masterLabelIndex.get(label);
        if (masterIndex === undefined) {
          return;
        }
        values[masterIndex] = entry.values[idx];
      });
      return {
        label: entry.label,
        values,
        color: colorByLocation.get(entry.locationId) || COMPARISON_COLORS[0]
      };
    });

    plotComparisonData(masterLabels, series, null, normalized[0].dates);
    clearWeatherServiceStatusMessage();
  } catch (error) {
    if (!comparisonActive || !comparisonRequestGuard.isCurrent(renderGeneration)) {
      return;
    }
    if (isOpenMeteoError(error)) {
      showWeatherServiceStatusMessage();
      return;
    }
    console.error("[comparison] Failed to build comparison plot.", error);
  }
}

async function refreshAllLocationCalculations() {
  const endDate = parseDateStringLocal(datumInput.value);
  if (
    !(endDate instanceof Date)
    || endDate.getFullYear() < HISTORICAL_DATA_START_YEAR
  ) {
    return;
  }
  const selection = zeitraumSelect.value;
  const key = `${formatDateLocal(endDate)}|${selection}`;
  const locations = getLocationsInOrder();
  try {
    await Promise.all(
      locations.map(async (location) => {
        if (!location.coordinates) {
          return;
        }
        if (location.calculations && location.calculations.lastGtsKey === key) {
          return;
        }
        await buildComparisonSeriesForLocation(location, endDate, selection, true);
      })
    );
    clearWeatherServiceStatusMessage();
  } catch (error) {
    if (isOpenMeteoError(error)) {
      showWeatherServiceStatusMessage();
      return;
    }
    console.error("[gts-refresh] Failed to refresh location data.", error);
  }
}

function updatePlotExpandedStates() {
  toggleGtsPlotBtn.setAttribute("aria-expanded", String(
    gtsPlotContainer.classList.contains("visible") && gtsPlotContainer.style.display !== "none"
  ));
  toggleTempPlotBtn.setAttribute("aria-expanded", String(
    tempPlotContainer.classList.contains("visible") && tempPlotContainer.style.display !== "none"
  ));
}

function setPlotVisibility(showGts, showTemp) {
  gtsPlotContainer.classList.toggle("visible", showGts);
  toggleGtsPlotBtn.textContent = showGts
    ? "Diagramm (GTS) ausblenden"
    : "Diagramm (GTS) anzeigen";

  tempPlotContainer.classList.toggle("visible", showTemp);
  toggleTempPlotBtn.textContent = showTemp
    ? "Diagramm (Tagesmitteltemperaturen) ausblenden"
    : "Diagramm (Tagesmitteltemperaturen) anzeigen";
  updatePlotExpandedStates();
}

function applyLocationState(location, { useToday = false } = {}) {
  const todayStr = getLocalTodayString();
  const selectedDate = !useToday && isSupportedHistoricalDate(location.ui.selectedDate)
    ? location.ui.selectedDate
    : todayStr;
  datumInput.value = selectedDate;
  datumInput.min = `${HISTORICAL_DATA_START_YEAR}-01-01`;
  datumInput.max = todayStr;
  if (location.ui.zeitraum) {
    zeitraumSelect.value = location.ui.zeitraum;
  }
  updateZeitraumSelect();
  if (location.ui.zeitraum) {
    zeitraumSelect.value = location.ui.zeitraum;
  }

  if (location.ui.selectedDate !== selectedDate) {
    updateActiveLocationUiState({
      selectedDate: datumInput.value,
      zeitraum: zeitraumSelect.value
    });
  }

  if (location.coordinates) {
    ortInput.value = formatCoordinates(location.coordinates.lat, location.coordinates.lon);
  } else {
    ortInput.value = "";
  }

  toggleCoordinatesLine();

  if (location.calculations.locationLabel) {
    locationNameOutput.textContent = `In der Nähe von: ${location.calculations.locationLabel}`;
  } else {
    locationNameOutput.textContent = "Standortname wird angezeigt...";
  }

  gtsYearRange = normalizeRegularGtsRange(parseInt(location.ui.gtsYearRange, 10));
  gtsRange20Active = Boolean(location.ui.gtsRange20Active);

  gtsColorScheme = location.ui.gtsColorScheme || "queen";
  if (gtsColorInputs.length > 0) {
    gtsColorInputs.forEach((input) => {
      input.checked = input.value === gtsColorScheme;
    });
  }
  updateGtsRangeVisibility();
  updateGtsRangeSelection();
  updateColorSchemeAvailability(
    getEffectiveGtsYearRange(),
    gtsColorScheme === "temperature" && gtsRange20Active
  );

  setPlotVisibility(location.ui.gtsPlotVisible, location.ui.tempPlotVisible);

  if (locationPanel) {
    locationPanel.setAttribute("aria-labelledby", `location-tab-${location.id}`);
  }

  updateLegendLocationLabel();
  updateMobileLabels();
}

function updateLegendLocationLabel() {
  const legendLabel = document.getElementById("legend-location-label");
  if (!legendLabel) {
    return;
  }
  if (comparisonActive) {
    legendLabel.textContent = "";
    legendLabel.style.display = "none";
    return;
  }
  const locations = getLocationsInOrder();
  if (locations.length <= 1) {
    legendLabel.textContent = "";
    legendLabel.style.display = "none";
    return;
  }
  const activeLocation = getActiveLocation();
  if (activeLocation) {
    legendLabel.textContent = `${activeLocation.name}:`;
  }
  legendLabel.style.display = "block";
  refreshTabTooltips();
}

function isNarrowLayout() {
  return typeof window !== "undefined"
    && typeof window.matchMedia === "function"
    && window.matchMedia("(max-width: 480px)").matches;
}

function ensureLabelTextSpan(label) {
  if (!label) {
    return null;
  }
  let span = label.querySelector(".label-text");
  if (!span) {
    const textNodes = Array.from(label.childNodes)
      .filter((node) => node.nodeType === Node.TEXT_NODE);
    const combinedText = textNodes.map((node) => node.textContent).join(" ").trim();
    textNodes.forEach((node) => label.removeChild(node));
    span = document.createElement("span");
    span.className = "label-text";
    if (combinedText) {
      span.dataset.fullText = combinedText;
    }
    label.appendChild(span);
  }
  return span;
}

function updateMobileLabels(force = false) {
  const narrow = isNarrowLayout();
  if (!force && lastNarrowLayout === narrow) {
    return;
  }
  lastNarrowLayout = narrow;

  const rangeLabels = document.querySelectorAll(".gts-range-group label");
  rangeLabels.forEach((label) => {
    const input = label.querySelector("input");
    if (!input) {
      return;
    }
    const span = ensureLabelTextSpan(label);
    if (!span) {
      return;
    }
    const fullText = span.dataset.fullText || span.textContent.trim();
    span.dataset.fullText = fullText;
    if (!narrow) {
      span.textContent = fullText;
      return;
    }
    const shortMap = {
      "1": "1J",
      "5": "5J",
      "10": "10J",
      "20": "20J"
    };
    span.textContent = shortMap[input.value] || fullText;
  });

  const colorLabelMap = {
    "gts-queen-label": "Königin",
    "gts-rainbow-label": "Regenb.",
    "gts-temp-label": "Temp"
  };
  Object.entries(colorLabelMap).forEach(([id, shortText]) => {
    const span = document.getElementById(id);
    if (!span) {
      return;
    }
    const fullText = span.dataset.fullText || span.textContent.trim();
    span.dataset.fullText = fullText;
    span.textContent = narrow ? shortText : fullText;
  });
}

function startEditingLocationName(locationId, nameElement) {
  const location = getLocationById(locationId);
  if (!location || !nameElement) {
    return;
  }

  const input = document.createElement("input");
  input.type = "text";
  input.className = "location-name-input";
  input.value = location.name;
  nameElement.replaceWith(input);
  input.focus();
  input.select();

  const commit = () => {
    renameLocation(locationId, input.value);
    renderLocationTabs();
  };

  input.addEventListener("blur", commit);
  input.addEventListener("keydown", (event) => {
    if (event.key === "Enter") {
      commit();
    }
    if (event.key === "Escape") {
      renderLocationTabs();
    }
  });
}

function activateComparisonTab() {
  if (comparisonActive) {
    return;
  }
  comparisonActive = true;
  if (plotUpdater) plotUpdater.invalidatePendingDisplay();
  const activeLocation = getActiveLocation();
  if (activeLocation) {
    applyLocationState(activeLocation);
  }
  setComparisonMode(true);
  renderLocationTabs();
  if (locationPanel) {
    locationPanel.setAttribute("aria-labelledby", "location-tab-compare");
  }
  renderComparisonPlot();
}

function renderLocationTabs() {
  if (!locationTabsContainer) {
    return;
  }
  locationTabsContainer.innerHTML = "";

  const locations = getLocationsInOrder();
  const activeId = getActiveLocationId();

  if (locations.length < 2 && comparisonActive) {
    comparisonActive = false;
    setComparisonMode(false);
  }

  locations.forEach((location) => {
    const tab = document.createElement("button");
    tab.type = "button";
    const isActiveLocation = !comparisonActive && location.id === activeId;
    tab.className = `location-tab${isActiveLocation ? " active" : ""}`;
    tab.dataset.locationId = location.id;
    tab.role = "tab";
    tab.id = `location-tab-${location.id}`;
    tab.setAttribute("aria-selected", isActiveLocation ? "true" : "false");
    tab.setAttribute("tabindex", isActiveLocation ? "0" : "-1");
    tab.setAttribute("aria-controls", "location-panel");

    const nameSpan = document.createElement("span");
    nameSpan.className = "location-name";
    nameSpan.textContent = location.name;
    nameSpan.addEventListener("dblclick", (event) => {
      event.preventDefault();
      event.stopPropagation();
      startEditingLocationName(location.id, nameSpan);
    });

    tab.appendChild(nameSpan);
    tab.addEventListener("click", () => {
      switchLocation(location.id);
    });

    locationTabsContainer.appendChild(tab);
  });

  const addTab = createLocationActionButton({
    id: "location-tab-add",
    className: "location-tab location-tab-add",
    label: "Standort hinzufügen",
    tooltipText: "Füge einen weiteren Standort hinzu.",
    text: "+"
  });
  addTab.addEventListener("click", () => {
    const syncPayload = getSyncPayload();
    createLocationEntry();
    applySyncToAllLocations(syncPayload);
    window.location.reload();
  });
  locationTabsContainer.appendChild(addTab);

  if (locations.length > 1) {
    const removeTab = createLocationActionButton({
      id: "location-tab-remove",
      className: "location-tab location-tab-remove",
      label: "Aktuellen Standort entfernen",
      tooltipText: "Entferne den aktuellen Standort.",
      text: "-"
    });
    removeTab.addEventListener("click", () => {
      const activeId = getActiveLocationId();
      confirmModal({
        title: "Eintrag wirklich löschen?",
        message: "Dies entfernt den Eintrag und alle zugehörigen Daten.",
        confirmText: "Löschen",
        cancelText: "Abbrechen"
      }).then((confirmed) => {
        if (!confirmed) {
          return;
        }
        const deleted = deleteLocationEntry(activeId);
        if (deleted) {
          window.location.reload();
        }
      });
    });
    locationTabsContainer.appendChild(removeTab);
  }

  if (locations.length >= 2) {
    const compareTab = document.createElement("button");
    compareTab.type = "button";
    compareTab.className = `location-tab location-tab-compare${comparisonActive ? " active" : ""}`;
    compareTab.role = "tab";
    compareTab.id = "location-tab-compare";
    compareTab.setAttribute("aria-selected", comparisonActive ? "true" : "false");
    compareTab.setAttribute("tabindex", comparisonActive ? "0" : "-1");
    compareTab.setAttribute("aria-controls", "location-panel");
    compareTab.dataset.tooltipText = "Vergleichsansicht";

    const compareLabel = document.createElement("span");
    compareLabel.className = "location-name location-name-compare";
    compareLabel.textContent = "Vergleich";
    compareTab.appendChild(compareLabel);
    compareTab.addEventListener("click", () => {
      activateComparisonTab();
    });

    locationTabsContainer.appendChild(compareTab);
  }

  const legendLabel = document.getElementById("legend-location-label");
  if (legendLabel) {
    updateLegendLocationLabel();
  }

}

function switchLocation(locationId) {
  if (!shouldSwitchLocation({
    currentId: getActiveLocationId(),
    targetId: locationId,
    comparisonActive
  })) {
    return;
  }
  if (comparisonActive) {
    comparisonActive = false;
    setComparisonMode(false);
  }
  const currentLocation = getActiveLocation();
  if (currentLocation) {
    updateActiveLocationUiState({
      selectedDate: datumInput.value,
      zeitraum: zeitraumSelect.value,
      gtsYearRange: gtsYearRange,
      gtsColorScheme: gtsColorScheme,
      gtsPlotVisible: gtsPlotContainer.classList.contains("visible"),
      tempPlotVisible: tempPlotContainer.classList.contains("visible")
    });
  }

  setActiveLocation(locationId);
  const nextLocation = getActiveLocation();
  if (!nextLocation) {
    return;
  }

  applyLocationState(nextLocation);
  renderLocationTabs();

  if (locationPanel) {
    locationPanel.setAttribute("aria-labelledby", `location-tab-${locationId}`);
  }

  if (plotUpdater) {
    plotUpdater.setLocationId(locationId);
    plotUpdater.run();
  }
  updateMobileLabels();
}

document.addEventListener('DOMContentLoaded', () => {
  // First, check if we're on a page that actually has these elements
  // (i.e. the index/home page). If not, skip the rest to avoid errors.
  ergebnisTextEl = document.getElementById('ergebnis-text');
  if (
    !datumInput ||
    !ortInput ||
    !zeitraumSelect ||
    !berechnenBtn ||
    !ortKarteBtn ||
    !mapCloseBtn ||
    !mapSaveBtn ||
    !datumPlusBtn ||
    !datumMinusBtn ||
    !datumHeuteBtn ||
    !toggleGtsPlotBtn ||
    !gtsPlotContainer ||
    !exportGtsPlotBtn ||
    !exportComparisonPlotBtn ||
    !gtsExportFormatSelect ||
    !toggleTempPlotBtn ||
    !tempPlotContainer ||
    !exportTemperaturePlotBtn ||
    !temperatureExportFormatSelect ||
    gtsRangeInputs.length === 0 ||
    gtsColorInputs.length === 0 ||
    !locationNameOutput ||
    !locationTabsContainer ||
    !locationPanel ||
    !ergebnisTextEl
  ) {
    return;
  }

  // 1) Build a new PlotUpdater
  const activeLocationId = getActiveLocationId();
  plotUpdater = new PlotUpdater({
    locationId: activeLocationId,
    ortInput,
    datumInput,
    zeitraumSelect,
    ergebnisTextEl,
    hinweisSection: document.querySelector('.hinweis-section'),
    gtsPlotContainer,
    tempPlotContainer,
    chartRefs: { chartGTS: null, chartTemp: null },
    locationNameOutput,
    getViewSettings: () => ({
      yearRange: getEffectiveGtsYearRange(),
      colorScheme: gtsColorScheme,
      showMinimumTemps
    })
  });

  const predictionPlotCheckbox = document.getElementById('show-gts-prediction');
  const syncPredictionControls = () => {
    const settings = loadPredictionSettings();
    if (predictionPlotCheckbox) predictionPlotCheckbox.checked = settings.showPrediction;
    const horizonSelect = document.getElementById('prediction-horizon');
    if (horizonSelect) horizonSelect.value = String(settings.horizonDays);
  };
  syncPredictionControls();
  // The hint section is regenerated; delegate changes to its stable ancestor.
  document.addEventListener('change', (event) => {
    if (event.target.id === 'prediction-horizon') {
      savePredictionSettings({ horizonDays: Number(event.target.value) });
    } else if (event.target.id === 'show-gts-prediction') {
      savePredictionSettings({ showPrediction: event.target.checked });
    } else {
      return;
    }
    syncPredictionControls();
    if (!comparisonActive) plotUpdater.run();
  });
  window.addEventListener('storage', (event) => {
    if (event.key === PREDICTION_SETTINGS_KEY || event.key === WINTER_TREATMENT_SETTINGS_KEY || event.key === null) {
      syncPredictionControls();
      if (!comparisonActive) plotUpdater.run();
    }
  });
  window.addEventListener('pageshow', (event) => {
    if (event.persisted) {
      syncPredictionControls();
      if (!comparisonActive) plotUpdater.run();
    }
  });

  const activeLocation = getActiveLocation();
  if (activeLocation) {
    // A new visit starts at today, rather than the date of the previous visit.
    applyLocationState(activeLocation, { useToday: true });
  }

  // IMPORTANT: Regardless of whether we have a last location or not, run the logic once
  // so that the Imkerliche Information is immediately computed.
  plotUpdater.run().then((recommendation) => {
    if (!recommendation?.date || showMinimumTemps || minimumTempsManuallyChanged) {
      return;
    }
    setPlotVisibility(gtsPlotContainer.classList.contains('visible'), true);
    updateActiveLocationUiState({ tempPlotVisible: true });
    document.getElementById('toggle-minimum-temperature')?.click();
  }).catch((error) => {
    console.error('[temperature] Could not initialize the frost temperature view.', error);
  });
  if (getLocationsInOrder().length > 1) {
    refreshAllLocationCalculations();
  }

  // 3) The version placeholder logic is done in index.html now.

  renderLocationTabs();

  applySyncToAllLocations(getSyncPayload());

  // Now set up event listeners
  setupEventListeners();
  updateMobileLabels(true);
});

/**
 * Attach event listeners (only if DOM elements exist).
 */
function setupEventListeners() {
  const minimumTemperatureButton = document.getElementById('toggle-minimum-temperature');
  if (minimumTemperatureButton) {
    minimumTemperatureButton.addEventListener('click', () => {
      minimumTempsManuallyChanged = true;
      showMinimumTemps = !showMinimumTemps;
      minimumTemperatureButton.setAttribute('aria-pressed', String(showMinimumTemps));
      minimumTemperatureButton.textContent = showMinimumTemps
        ? 'Tagesminimaltemperaturen ausblenden'
        : 'Tagesminimaltemperaturen einblenden';
      plotUpdater.run();
    });
  }
  let releaseMapDialogFocus = null;
  let resizeTimer = null;
  window.addEventListener("resize", () => {
    if (resizeTimer) {
      clearTimeout(resizeTimer);
    }
    resizeTimer = window.setTimeout(() => {
      updateMobileLabels();
      const gtsCanvas = document.getElementById("plot-canvas");
      const tempCanvas = document.getElementById("temp-plot");
      const gtsChart = gtsCanvas ? Chart.getChart(gtsCanvas) : null;
      const tempChart = tempCanvas ? Chart.getChart(tempCanvas) : null;
      if (gtsChart) {
        requestAnimationFrame(() => {
          gtsChart.resize();
          gtsChart.update("none");
        });
      }
      if (tempChart) {
        requestAnimationFrame(() => {
          tempChart.resize();
          tempChart.update("none");
        });
      }
    }, 120);
  });

  const tooltipPairs = [
    { labelId: "gts-queen-label", tooltipId: "gts-queen-tooltip" },
    { labelId: "gts-rainbow-label", tooltipId: "gts-rainbow-tooltip" },
    { labelId: "gts-temp-label", tooltipId: "gts-temp-tooltip" },
    { labelId: "datum-label", tooltipId: "datum-tooltip" }
  ];

  tooltipPairs.forEach(({ labelId, tooltipId }) => {
    const label = document.getElementById(labelId);
    const tooltip = document.getElementById(tooltipId);
    let tooltipTimer = null;

    const showTooltip = () => {
      if (!label || !tooltip) {
        return;
      }
      const rect = label.getBoundingClientRect();
      tooltip.style.top = `${window.scrollY + rect.top - tooltip.offsetHeight - 8}px`;
      tooltip.style.left = `${window.scrollX + rect.left}px`;
      tooltip.classList.add("is-visible");
      tooltip.setAttribute("aria-hidden", "false");
    };

    const scheduleTooltip = () => {
      if (tooltipTimer) {
        clearTimeout(tooltipTimer);
      }
      tooltipTimer = window.setTimeout(showTooltip, 300);
    };

    const hideTooltip = () => {
      if (tooltipTimer) {
        clearTimeout(tooltipTimer);
        tooltipTimer = null;
      }
      if (!tooltip) {
        return;
      }
      tooltip.classList.remove("is-visible");
      tooltip.setAttribute("aria-hidden", "true");
    };

    if (label && tooltip) {
      label.addEventListener("mouseenter", scheduleTooltip);
      label.addEventListener("mouseleave", hideTooltip);
      label.addEventListener("focus", scheduleTooltip);
      label.addEventListener("blur", hideTooltip);
    }
  });

  const tabTooltipText = "Mit den Pfeiltasten ← und → kannst du zwischen den Standorten wechseln – ideal zum Vergleichen. Per Doppelklick kannst Du den Namen ändern.";
  const tabTooltipGate = createTooltipGate({
    key: "beelotTabTooltipCount",
    every: 10,
    storage: window.localStorage
  });
  let tabTooltip = document.getElementById("location-tab-tooltip");
  if (!tabTooltip) {
    tabTooltip = document.createElement("div");
    tabTooltip.id = "location-tab-tooltip";
    tabTooltip.className = "tooltip";
    tabTooltip.setAttribute("role", "tooltip");
    tabTooltip.setAttribute("aria-hidden", "true");
    tabTooltip.textContent = tabTooltipText;
    document.body.appendChild(tabTooltip);
  }
  let tabTooltipTimer = null;

  const showTabTooltip = (target) => {
    if (!target) {
      return;
    }
    const customText = target.dataset.tooltipText;
    tabTooltip.textContent = customText || tabTooltipText;
    const rect = target.getBoundingClientRect();
    tabTooltip.style.top = `${window.scrollY + rect.top - tabTooltip.offsetHeight - 8}px`;
    tabTooltip.style.left = `${window.scrollX + rect.left}px`;
    tabTooltip.classList.add("is-visible");
    tabTooltip.setAttribute("aria-hidden", "false");
  };

  const scheduleTabTooltip = (event) => {
    if (tabTooltipTimer) {
      clearTimeout(tabTooltipTimer);
    }
    if (!tabTooltipGate.shouldShow()) {
      return;
    }
    const target = event.currentTarget;
    tabTooltipTimer = window.setTimeout(() => showTabTooltip(target), 300);
  };

  const hideTabTooltip = () => {
    if (tabTooltipTimer) {
      clearTimeout(tabTooltipTimer);
      tabTooltipTimer = null;
    }
    tabTooltip.classList.remove("is-visible");
    tabTooltip.setAttribute("aria-hidden", "true");
  };

  const bindTabTooltip = (element) => {
    if (!element) {
      return;
    }
    element.setAttribute("aria-describedby", tabTooltip.id);
    element.addEventListener("mouseenter", scheduleTabTooltip);
    element.addEventListener("mouseleave", hideTabTooltip);
    element.addEventListener("focus", scheduleTabTooltip);
    element.addEventListener("blur", hideTabTooltip);
  };

  const attachTabTooltips = () => {
    const tabElements = document.querySelectorAll(".location-tab");
    tabElements.forEach((tab) => {
      if (tab.dataset.tooltipBound === "true") {
        return;
      }
      tab.dataset.tooltipBound = "true";
      bindTabTooltip(tab);
    });
    const legendLabel = document.getElementById("legend-location-label");
    if (legendLabel && legendLabel.style.display !== "none") {
      if (legendLabel.dataset.tooltipBound !== "true") {
        legendLabel.dataset.tooltipBound = "true";
        bindTabTooltip(legendLabel);
      }
    }
  };

  const tabsRoot = document.getElementById("location-tabs");
  if (tabsRoot) {
    const observer = new MutationObserver(() => {
      attachTabTooltips();
    });
    observer.observe(tabsRoot, { childList: true });
  }
  refreshTabTooltips = attachTabTooltips;
  attachTabTooltips();

  const modalAccept = document.getElementById("confirm-modal-accept");
  const modalCancel = document.getElementById("confirm-modal-cancel");
  const modalOverlay = document.getElementById("confirm-modal");
  if (modalAccept && modalCancel && modalOverlay) {
    modalAccept.addEventListener("click", () => closeConfirmModal(true));
    modalCancel.addEventListener("click", () => closeConfirmModal(false));
    modalOverlay.addEventListener("click", (event) => {
      if (event.target === modalOverlay) {
        closeConfirmModal(false);
      }
    });
  }

  gtsRangeInputs.forEach((input) => {
    input.addEventListener('change', () => {
      if (!input.checked) {
        return;
      }
      const selectedValue = parseInt(input.value, 10);
      if (selectedValue === GTS_RANGE_20) {
        if (gtsColorScheme !== "temperature") {
          gtsRange20Active = false;
          updateGtsRangeSelection();
          return;
        }
        gtsRange20Active = true;
        updateActiveLocationUiState({ gtsRange20Active });
      } else {
        gtsYearRange = normalizeRegularGtsRange(selectedValue);
        gtsRange20Active = false;
        updateActiveLocationUiState({ gtsYearRange, gtsRange20Active });
      }
      updateGtsRangeVisibility();
      updateGtsRangeSelection();
      updateColorSchemeAvailability(
        getEffectiveGtsYearRange(),
        gtsColorScheme === "temperature" && gtsRange20Active
      );
      if (plotUpdater) {
        plotUpdater.run();
      }
    });
  });

  gtsColorInputs.forEach((input) => {
    input.addEventListener('change', () => {
      if (!input.checked) {
        return;
      }
      if (getEffectiveGtsYearRange() === 1) {
        return;
      }
      gtsColorScheme = input.value;
      updateActiveLocationUiState({ gtsColorScheme });
      updateGtsRangeVisibility();
      updateGtsRangeSelection();
      updateColorSchemeAvailability(
        getEffectiveGtsYearRange(),
        gtsColorScheme === "temperature" && gtsRange20Active
      );
      if (plotUpdater) {
        plotUpdater.run();
      }
    });
  });

  // Whenever the user manually changes the ortInput, show/hide coords line & re-run
  ortInput.addEventListener('change', () => {
    toggleCoordinatesLine();
    updateActiveLocationUiState({
      selectedDate: datumInput.value,
      zeitraum: zeitraumSelect.value
    });
    plotUpdater.run();
    if (getLocationsInOrder().length > 1) {
      refreshAllLocationCalculations();
    }
  });

  zeitraumSelect.addEventListener('change', () => {
    if (comparisonActive) {
      updateAllLocationsUiState({ zeitraum: zeitraumSelect.value });
      renderComparisonPlot();
      return;
    }
    updateActiveLocationUiState({ zeitraum: zeitraumSelect.value });
    plotUpdater.run();
    if (getLocationsInOrder().length > 1) {
      refreshAllLocationCalculations();
    }
  });

  datumInput.addEventListener('change', () => {
    if (!isSupportedHistoricalDate(datumInput.value)) {
      return;
    }
    updateZeitraumSelect();
    if (comparisonActive) {
      updateAllLocationsUiState({
        selectedDate: datumInput.value,
        zeitraum: zeitraumSelect.value
      });
      renderComparisonPlot();
      return;
    }
    updateActiveLocationUiState({
      selectedDate: datumInput.value,
      zeitraum: zeitraumSelect.value
    });
    plotUpdater.run();
    if (getLocationsInOrder().length > 1) {
      refreshAllLocationCalculations();
    }
  });

  datumInput.addEventListener('blur', () => {
    if (!isSupportedHistoricalDate(datumInput.value)) {
      datumInput.value = getStoredOrTodayDateValue();
    }
  });

  berechnenBtn.addEventListener('click', () => {
    plotUpdater.run();
    if (getLocationsInOrder().length > 1) {
      refreshAllLocationCalculations();
    }
  });

  datumPlusBtn.addEventListener('click', () => {
    const todayStr = getLocalTodayString();
    const baseDate = datumInput.value || todayStr;
    const shifted = shiftDateStringByDays(baseDate, 1, todayStr);
    if (!shifted) {
      return;
    }
    datumInput.value = shifted;
    updateZeitraumSelect();
    if (comparisonActive) {
      updateAllLocationsUiState({
        selectedDate: datumInput.value,
        zeitraum: zeitraumSelect.value
      });
      renderComparisonPlot();
      return;
    }
    updateActiveLocationUiState({
      selectedDate: datumInput.value,
      zeitraum: zeitraumSelect.value
    });
    plotUpdater.run();
    if (getLocationsInOrder().length > 1) {
      refreshAllLocationCalculations();
    }
  });

  datumMinusBtn.addEventListener('click', () => {
    const baseDate = datumInput.value || getLocalTodayString();
    const shifted = shiftDateStringByDays(baseDate, -1);
    if (!shifted) {
      return;
    }
    datumInput.value = shifted;
    updateZeitraumSelect();
    if (comparisonActive) {
      updateAllLocationsUiState({
        selectedDate: datumInput.value,
        zeitraum: zeitraumSelect.value
      });
      renderComparisonPlot();
      return;
    }
    updateActiveLocationUiState({
      selectedDate: datumInput.value,
      zeitraum: zeitraumSelect.value
    });
    plotUpdater.run();
    if (getLocationsInOrder().length > 1) {
      refreshAllLocationCalculations();
    }
  });

  // Allow + and - keys for date increment/decrement
  document.addEventListener('keydown', (event) => {
    if (
      blocksGlobalShortcut(event.target)
      || blocksGlobalShortcut(document.activeElement)
    ) {
      return;
    }
    if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
      event.preventDefault();
      event.stopPropagation();
      const locations = getLocationsInOrder();
      if (locations.length <= 1) {
        return;
      }
      const offset = event.key === "ArrowLeft" ? -1 : 1;
      const target = getNextTabTarget({
        locations,
        activeLocationId: getActiveLocationId(),
        comparisonActive,
        offset
      });
      if (!target) {
        return;
      }
      if (target.type === "compare") {
        activateComparisonTab();
        return;
      }
      switchLocation(target.id);
      return;
    }
    if (event.key === "+" || event.code === "NumpadAdd") {
      datumPlusBtn.click();
    } else if (event.key === "-" || event.code === "NumpadSubtract") {
      datumMinusBtn.click();
    }
  });

  datumHeuteBtn.addEventListener('click', () => {
    const newToday = getLocalTodayString();
    datumInput.value = newToday;
    updateZeitraumSelect();
    if (comparisonActive) {
      updateAllLocationsUiState({
        selectedDate: datumInput.value,
        zeitraum: zeitraumSelect.value
      });
      renderComparisonPlot();
      return;
    }
    updateActiveLocationUiState({
      selectedDate: datumInput.value,
      zeitraum: zeitraumSelect.value
    });
    plotUpdater.run();
    if (getLocationsInOrder().length > 1) {
      refreshAllLocationCalculations();
    }
  });

  ergebnisTextEl.addEventListener('click', (event) => {
    const target = event.target;
    if (target && target.id === "ergebnis-heute") {
      datumHeuteBtn.click();
    }
  });

  toggleGtsPlotBtn.addEventListener("click", () => {
    gtsPlotContainer.classList.toggle("visible");
    toggleGtsPlotBtn.textContent = gtsPlotContainer.classList.contains("visible")
      ? "Diagramm (GTS) ausblenden"
      : "Diagramm (GTS) anzeigen";
    updatePlotExpandedStates();
    updateActiveLocationUiState({
      gtsPlotVisible: gtsPlotContainer.classList.contains("visible")
    });
  });

  toggleTempPlotBtn.addEventListener("click", () => {
    tempPlotContainer.classList.toggle("visible");
    toggleTempPlotBtn.textContent = tempPlotContainer.classList.contains("visible")
      ? "Diagramm (Tagesmitteltemperaturen) ausblenden"
      : "Diagramm (Tagesmitteltemperaturen) anzeigen";
    updatePlotExpandedStates();
    updateActiveLocationUiState({
      tempPlotVisible: tempPlotContainer.classList.contains("visible")
    });
  });

  exportGtsPlotBtn.addEventListener(
    "click",
    () => exportPlotData("plot-canvas", "GTS", gtsExportFormatSelect.value)
  );
  exportComparisonPlotBtn.addEventListener(
    "click",
    () => exportPlotData("plot-canvas", "comparison", gtsExportFormatSelect.value)
  );
  exportTemperaturePlotBtn.addEventListener(
    "click",
    () => exportPlotData("temp-plot", "temperature", temperatureExportFormatSelect.value)
  );

  ortKarteBtn.addEventListener('click', () => {
    const activeLocation = getActiveLocation();
    logAddressDebug("open map requested", {
      activeLocationId: activeLocation?.id,
      coordinates: activeLocation?.coordinates || null,
      mapState: activeLocation?.ui?.map || null
    });
    const mapPopup = document.getElementById('map-popup');
    if (!mapPopup) {
      return;
    }
    mapPopup.removeAttribute("inert");
    mapPopup.style.display = 'block';
    mapPopup.setAttribute("aria-hidden", "false");
    releaseMapDialogFocus = containDialogFocus(mapPopup, {
      initialFocus: mapCloseBtn,
      onEscape: () => closeMapPopup()
    });
    initOrUpdateMap();
  });

  const closeMapPopup = () => {
    const mapPopup = document.getElementById('map-popup');
    if (!mapPopup) {
      return;
    }
    mapPopup.style.display = 'none';
    mapPopup.setAttribute("aria-hidden", "true");
    mapPopup.setAttribute("inert", "");
    if (releaseMapDialogFocus) {
      releaseMapDialogFocus();
      releaseMapDialogFocus = null;
    }
  };

  mapCloseBtn.addEventListener('click', closeMapPopup);

  mapSaveBtn.addEventListener('click', () => {
    // Saves lat/lon to ortInput
    saveMapSelection();
    closeMapPopup();

    // Force the same logic as if the user had typed in ortInput
    ortInput.dispatchEvent(new Event("change"));

    // Programmatically click the hidden "berechnenBtn"
    berechnenBtn.click();
  });

  const addressInputBtn = document.getElementById("adresse-eingeben-btn");
  const addressPopup = document.getElementById("address-popup");
  const addressStreetInput = document.getElementById("address-strasse");
  const addressCityInput = document.getElementById("address-ort");
  const addressCountryInput = document.getElementById("address-land");
  const addressApplyBtn = document.getElementById("address-apply-btn");
  const addressCloseBtn = document.getElementById("address-close-btn");
  const addressStatus = document.getElementById("address-status");
  const addressChoiceBlock = document.getElementById("address-choice-block");
  const addressChoiceSelect = document.getElementById("address-choice-select");
  const addressChoiceApplyBtn = document.getElementById("address-choice-apply-btn");
  let pendingAddressChoices = [];
  let lastAddressPopupFocusTarget = null;
  let addressResolveInFlight = false;
  let releaseAddressDialogFocus = null;

  if (
    addressInputBtn
    && addressPopup
    && addressStreetInput
    && addressCityInput
    && addressCountryInput
    && addressApplyBtn
    && addressCloseBtn
    && addressStatus
    && addressChoiceBlock
    && addressChoiceSelect
    && addressChoiceApplyBtn
  ) {
    addressPopup.setAttribute("inert", "");

    const setAddressStatus = (message, isError = false) => {
      addressStatus.textContent = message;
      addressStatus.style.color = isError ? "#802020" : "#206020";
    };

    const hideChoiceBlock = () => {
      pendingAddressChoices = [];
      addressChoiceSelect.innerHTML = "";
      addressChoiceApplyBtn.disabled = true;
      addressChoiceBlock.style.display = "none";
      addressApplyBtn.disabled = false;
    };

    const applyResolvedAddress = async (resolved, userInput) => {
      const { lat, lon, normalized } = resolved;
      logAddressDebug("applyResolvedAddress", {
        resolved,
        userInput: normalizeAddressFormData(userInput)
      });
      if (resolved && typeof resolved.label === "string" && resolved.label.trim()) {
        setAddressStatus(`Ausgewählt: ${resolved.label}`);
        await new Promise((resolve) => setTimeout(resolve, 500));
      }
      persistAddressSuggestion(normalized);

      const activeId = getActiveLocationId();
      if (activeId) {
        updateLocation(activeId, (location) => {
          location.coordinates = { lat, lon };
          location.ui.address = { ...normalized };
          location.ui.map.lastPos = `${lat},${lon}`;
          location.ui.map.lastZoom = DEFAULT_ADDRESS_ZOOM;
          location.ui.map.addressViewportMeters = DEFAULT_ADDRESS_VIEWPORT_METERS;
        });
      }

      ortInput.value = formatCoordinates(lat, lon);
      toggleCoordinatesLine();

      closeAddressPopup();
      plotUpdater.run();
      if (getLocationsInOrder().length > 1) {
        refreshAllLocationCalculations();
      }
    };

    const showAmbiguityChoices = (choices) => {
      const sortedChoices = [...choices].sort((left, right) =>
        String(left.label || "").localeCompare(String(right.label || ""), "de")
      );
      pendingAddressChoices = sortedChoices;
      logAddressDebug("showAmbiguityChoices", {
        count: sortedChoices.length,
        labels: sortedChoices.map((entry) => entry.label)
      });
      addressChoiceSelect.innerHTML = "";
      sortedChoices.forEach((choice, index) => {
        const option = document.createElement("option");
        option.value = String(index);
        option.textContent = choice.label;
        addressChoiceSelect.appendChild(option);
      });
      addressChoiceSelect.selectedIndex = sortedChoices.length > 0 ? 0 : -1;
      addressChoiceApplyBtn.disabled = sortedChoices.length === 0;
      addressChoiceBlock.style.display = "grid";
      addressApplyBtn.disabled = true;
      setAddressStatus("Mehrere Orte gefunden. Bitte wähle den passenden Ort aus.");
    };

    const fillAddressForm = (addressData) => {
      const normalized = normalizeAddressFormData(addressData);
      addressStreetInput.value = normalized.street;
      addressCityInput.value = normalized.city;
      addressCountryInput.value = normalized.country;
    };

    const openAddressPopup = () => {
      lastAddressPopupFocusTarget = document.activeElement instanceof HTMLElement
        ? document.activeElement
        : addressInputBtn;
      fillAddressForm(getSuggestedAddressForActiveLocation());
      setAddressStatus("");
      hideChoiceBlock();
      addressPopup.removeAttribute("inert");
      addressPopup.classList.add("visible");
      addressPopup.setAttribute("aria-hidden", "false");
      releaseAddressDialogFocus = containDialogFocus(addressPopup, {
        initialFocus: addressCityInput,
        returnFocus: lastAddressPopupFocusTarget,
        onEscape: () => closeAddressPopup()
      });
    };

    const closeAddressPopup = () => {
      addressPopup.classList.remove("visible");
      addressPopup.setAttribute("aria-hidden", "true");
      addressPopup.setAttribute("inert", "");
      if (releaseAddressDialogFocus) {
        releaseAddressDialogFocus();
        releaseAddressDialogFocus = null;
      }
      setAddressStatus("");
      hideChoiceBlock();
      lastAddressPopupFocusTarget = null;
    };

    const applyAddressSelection = async () => {
      if (addressResolveInFlight) {
        return;
      }
      const inputData = {
        street: addressStreetInput.value,
        city: addressCityInput.value,
        country: addressCountryInput.value
      };

      const normalized = normalizeAddressFormData(inputData);
      if (!normalized.city) {
        setAddressStatus("Bitte gib mindestens einen Ort an.", true);
        addressCityInput.focus();
        return;
      }

      setAddressStatus("Adresse wird aufgelöst ...");
      hideChoiceBlock();
      addressApplyBtn.disabled = true;
      addressResolveInFlight = true;

      try {
        const resolved = await geocodeAddress(normalized);
        if (resolved && Array.isArray(resolved.ambiguous) && resolved.ambiguous.length > 1) {
          showAmbiguityChoices(resolved.ambiguous);
          return;
        }
        await applyResolvedAddress(resolved, inputData);
      } catch (error) {
        setAddressStatus(error instanceof Error ? error.message : "Adresse konnte nicht verarbeitet werden.", true);
      } finally {
        addressResolveInFlight = false;
        if (pendingAddressChoices.length === 0) {
          addressApplyBtn.disabled = false;
        }
      }
    };

    addressInputBtn.addEventListener("click", openAddressPopup);
    addressCloseBtn.addEventListener("click", closeAddressPopup);
    addressApplyBtn.addEventListener("click", applyAddressSelection);
    addressChoiceApplyBtn.addEventListener("click", async () => {
      if (addressResolveInFlight) {
        return;
      }
      const selectedIndex = parseInt(addressChoiceSelect.value, 10);
      if (!Number.isFinite(selectedIndex) || selectedIndex < 0) {
        setAddressStatus("Bitte einen Ort aus der Liste auswählen.", true);
        return;
      }
      const selected = pendingAddressChoices[selectedIndex];
      if (!selected || !Number.isFinite(selected.lat) || !Number.isFinite(selected.lon)) {
        setAddressStatus("Bitte zuerst einen Ort aus der Liste auswählen.", true);
        return;
      }
      logAddressDebug("ambiguity choice selected", {
        selectedIndex,
        selected
      });
      addressResolveInFlight = true;
      try {
        const inputData = {
          street: addressStreetInput.value,
          city: addressCityInput.value,
          country: addressCountryInput.value
        };
        const normalizedInput = normalizeAddressFormData(inputData);
        let resolvedSelection = selected;

        if (normalizedInput.street) {
          setAddressStatus("Adresse in ausgewähltem Ort wird geprüft ...");
          addressChoiceApplyBtn.disabled = true;
          try {
            resolvedSelection = await geocodeAddress({
              street: normalizedInput.street,
              city: selected.normalized?.city || normalizedInput.city,
              country: normalizedInput.country,
              forcedSettlement: selected
            });
          } finally {
            if (addressChoiceBlock.style.display !== "none") {
              addressChoiceApplyBtn.disabled = false;
            }
          }
          if (resolvedSelection && Array.isArray(resolvedSelection.ambiguous) && resolvedSelection.ambiguous.length > 1) {
            showAmbiguityChoices(resolvedSelection.ambiguous);
            return;
          }
        }

        await applyResolvedAddress(resolvedSelection, inputData);
      } catch (error) {
        setAddressStatus(error instanceof Error ? error.message : "Adresse konnte nicht verarbeitet werden.", true);
      } finally {
        addressResolveInFlight = false;
      }
    });

    [addressStreetInput, addressCityInput, addressCountryInput].forEach((input) => {
      input.addEventListener("keydown", (event) => {
        if (event.key === "Enter") {
          event.preventDefault();
          applyAddressSelection();
        }
      });
    });

    addressPopup.addEventListener("click", (event) => {
      if (event.target === addressPopup) {
        closeAddressPopup();
      }
    });
  }

}
