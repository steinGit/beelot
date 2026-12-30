/**
 * @module ui
 * UI-Interaktionen, DOM-Referenzen, Anzeigen/Verstecken von Elementen
 */

import { t } from "./i18n.js";
import {
  formatCoordinates,
  getActiveLocation,
  normalizeCoordinates,
  updateLocation
} from './locationStore.js';
import {
  clearServiceFailure,
  reportServiceFailure,
  SERVICE_IDS
} from './externalServiceStatus.js';

// DOM references
export const ortInput          = document.getElementById('ort');
export const datumInput        = document.getElementById('datum');
export const zeitraumSelect    = document.getElementById('zeitraum');
export const berechnenBtn      = document.getElementById('berechnen-btn');

export const ortKarteBtn       = document.getElementById('ort-karte-btn');
export const mapCloseBtn       = document.getElementById('map-close-btn');
export const mapSaveBtn        = document.getElementById('map-save-btn');

export const datumPlusBtn      = document.getElementById('datum-plus');
export const datumMinusBtn     = document.getElementById('datum-minus');
export const datumHeuteBtn     = document.getElementById('datum-heute');

export const toggleGtsPlotBtn  = document.getElementById('toggle-gts-plot');
export const gtsPlotContainer  = document.getElementById('gts-plot-container');
export const exportGtsPlotBtn  = document.getElementById('export-gts-plot');
export const exportComparisonPlotBtn = document.getElementById('export-comparison-plot');
export const gtsExportFormatSelect = document.getElementById('gts-export-format');

export const gtsRangeInputs = Array.from(document.querySelectorAll('input[name="gts-range"]'));
export const gtsColorInputs = Array.from(document.querySelectorAll('input[name="gts-color-scheme"]'));

export const toggleTempPlotBtn = document.getElementById('toggle-temp-plot');
export const tempPlotContainer = document.getElementById('temp-plot-container');
export const exportTemperaturePlotBtn = document.getElementById('export-temperature-plot');
export const temperatureExportFormatSelect = document.getElementById('temperature-export-format');

export const locationNameOutput = document.getElementById('location-name');
export const locationTabsContainer = document.getElementById('location-tabs');
export const locationPanel = document.getElementById('location-panel');

// Leaflet map references
let map = null;
let marker = null;
let selectedLatLng = null;
let mapTileLayer = null;
const GLOBAL_MAP_VIEW_KEY = "beelotLastMapView";
const DEFAULT_ADDRESS_VIEWPORT_METERS = 1000;
const METERS_PER_DEGREE_LAT = 111320;
const OPEN_STREET_MAP_SOURCE = "openstreetmap-tiles";
let mapTileLoadFailed = false;
let mapRecoveryListenerRegistered = false;

function retryFailedMapTiles() {
  if (!mapTileLoadFailed || !mapTileLayer || typeof mapTileLayer.redraw !== "function") {
    return;
  }
  mapTileLayer.redraw();
}

function registerMapRecoveryListener() {
  if (mapRecoveryListenerRegistered) {
    return;
  }
  window.addEventListener("online", retryFailedMapTiles);
  mapRecoveryListenerRegistered = true;
}

function parseStoredPosition(lastPos) {
  if (typeof lastPos !== "string" || !lastPos.includes(",")) {
    return null;
  }
  const coords = lastPos.split(",");
  const lat = parseFloat(coords[0]);
  const lon = parseFloat(coords[1]);
  return normalizeCoordinates(lat, lon);
}

function setMarkerForLocation(lat, lon) {
  if (!map) {
    return;
  }
  selectedLatLng = { lat, lng: lon };
  if (marker) {
    map.removeLayer(marker);
  }
  marker = L.marker([lat, lon], { alt: t("Standortmarkierung") }).addTo(map);
}

function clearMarkerSelection() {
  selectedLatLng = null;
  if (map && marker) {
    map.removeLayer(marker);
    marker = null;
  }
}

function applyAddressViewport(lat, lon, viewportMeters) {
  if (!map) {
    return;
  }
  const meters = Number.isFinite(viewportMeters) && viewportMeters > 0
    ? viewportMeters
    : DEFAULT_ADDRESS_VIEWPORT_METERS;
  const halfMeters = meters / 2;
  const latHalfDelta = halfMeters / METERS_PER_DEGREE_LAT;
  const cosLat = Math.cos((lat * Math.PI) / 180);
  const lonHalfDelta = Math.abs(cosLat) < 1e-6
    ? latHalfDelta
    : halfMeters / (METERS_PER_DEGREE_LAT * cosLat);
  const southWest = [lat - latHalfDelta, lon - lonHalfDelta];
  const northEast = [lat + latHalfDelta, lon + lonHalfDelta];
  map.fitBounds([southWest, northEast], {
    animate: false,
    padding: [0, 0]
  });
  map.panTo([lat, lon], { animate: false });
}

function applyActiveLocationMapView(activeLocation) {
  if (!map) {
    return;
  }
  if (!activeLocation || !activeLocation.coordinates) {
    clearMarkerSelection();
    return;
  }

  const lat = activeLocation.coordinates.lat;
  const lon = activeLocation.coordinates.lon;
  const mapState = activeLocation.ui?.map || {};
  const viewportMeters = Number(mapState.addressViewportMeters);

  if (Number.isFinite(viewportMeters) && viewportMeters > 0) {
    applyAddressViewport(lat, lon, viewportMeters);
    setMarkerForLocation(lat, lon);
    updateLocation(activeLocation.id, (location) => {
      location.ui.map.lastPos = `${lat},${lon}`;
      location.ui.map.lastZoom = map.getZoom();
      location.ui.map.addressViewportMeters = null;
    });
    return;
  }

  const storedPos = parseStoredPosition(mapState.lastPos);
  const storedZoom = parseInt(mapState.lastZoom, 10);
  if (storedPos && Number.isFinite(storedZoom)) {
    map.setView([storedPos.lat, storedPos.lon], storedZoom);
  } else {
    map.setView([lat, lon], 12);
  }
  setMarkerForLocation(lat, lon);
}

/**
 * Initializes or updates the Leaflet map overlay.
 */
export function initOrUpdateMap() {
  const activeLocation = getActiveLocation();
  if (!map) {
    if (typeof L === "undefined") {
      reportServiceFailure(SERVICE_IDS.OPEN_STREET_MAP, OPEN_STREET_MAP_SOURCE);
      return;
    }
    map = L.map('map', { zoomControl: false }).setView([51.1657, 10.4515], 6);
    L.control?.zoom({
      zoomInTitle: t("Vergrößern"),
      zoomOutTitle: t("Verkleinern")
    }).addTo(map);
    mapTileLayer = L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxZoom: 19,
      attribution: t('© OpenStreetMap-Mitwirkende')
    });
    if (typeof mapTileLayer.on === "function") {
      mapTileLayer.on("loading", () => {
        mapTileLoadFailed = false;
      });
      mapTileLayer.on("tileerror", () => {
        mapTileLoadFailed = true;
        reportServiceFailure(SERVICE_IDS.OPEN_STREET_MAP, OPEN_STREET_MAP_SOURCE);
      });
      mapTileLayer.on("load", () => {
        if (!mapTileLoadFailed) {
          clearServiceFailure(OPEN_STREET_MAP_SOURCE);
        }
      });
    }
    mapTileLayer.addTo(map);
    registerMapRecoveryListener();

    map.on('click', (e) => {
      const coordinates = normalizeCoordinates(e.latlng.lat, e.latlng.lng);
      if (!coordinates) {
        return;
      }
      if (marker) {
        map.removeLayer(marker);
      }
      selectedLatLng = { lat: coordinates.lat, lng: coordinates.lon };
      marker = L.marker(selectedLatLng, { alt: t("Standortmarkierung") }).addTo(map);
    });

    map.on('moveend', () => {
      const center = map.getCenter();
      const coordinates = normalizeCoordinates(center.lat, center.lng);
      if (!coordinates) {
        return;
      }
      localStorage.setItem(
        GLOBAL_MAP_VIEW_KEY,
        JSON.stringify({ lat: coordinates.lat, lon: coordinates.lon, zoom: map.getZoom() })
      );
    });

    // Restore last map position/zoom for active location
    const globalMapView = localStorage.getItem(GLOBAL_MAP_VIEW_KEY);
    if (globalMapView) {
      try {
        const parsed = JSON.parse(globalMapView);
        if (parsed && typeof parsed.lat === "number" && typeof parsed.lon === "number") {
          map.setView([parsed.lat, parsed.lon], parseInt(parsed.zoom, 10) || map.getZoom());
        }
      } catch (error) {
        console.warn("[ui.js] Failed to parse stored map view.", error);
      }
    }

    applyActiveLocationMapView(activeLocation);
  } else {
    // If map already exists, just refresh sizing
    setTimeout(() => {
      map.invalidateSize();
      applyActiveLocationMapView(activeLocation);
    }, 100);
  }
}

/**
 * Saves the currently selected map location back to #ort + localStorage
 */
export function saveMapSelection() {
  if (selectedLatLng) {
    const coordinates = normalizeCoordinates(selectedLatLng.lat, selectedLatLng.lng);
    if (!coordinates) {
      return;
    }
    const locString = formatCoordinates(coordinates.lat, coordinates.lon);
    ortInput.value = locString;
    const activeLocation = getActiveLocation();
    if (activeLocation) {
      updateLocation(activeLocation.id, (location) => {
        delete location.ui.address.postalCenter;
        location.coordinates = {
          lat: coordinates.lat,
          lon: coordinates.lon
        };
        const center = normalizeCoordinates(map.getCenter().lat, map.getCenter().lng);
        location.ui.map.lastPos = center ? `${center.lat},${center.lon}` : null;
        location.ui.map.lastZoom = map.getZoom();
        location.ui.map.addressViewportMeters = null;
      });
    }
  }
  const mapPopup = document.getElementById('map-popup');
  if (mapPopup) {
    mapPopup.style.display = 'none';
  }
}
