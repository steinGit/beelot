// FILE: /home/fridtjofstein/privat/beelot/assets/js/plotUpdater.js

/**
 * @module plotUpdater
 * Responsible for orchestrating the steps to fetch, compute, and plot the data
 */

import { debugEvent, debugGts } from "./debug.js";
import { t, displayLocation, displayCountry, locale, shortDate } from "./i18n.js";
import { plotData, plotDailyTemps, plotMultipleYearData } from './charts.js';
import { HISTORICAL_DATA_START_YEAR, isOpenMeteoError } from './dataService.js';
import {
  calculateGTS,
  buildYearData,
  buildFullYearData,
  computeStartDate
} from './logic.js';
import { updateHinweisSection } from './information.js';
import { formatDateLocal, isValidDate, parseDateStringLocal } from './utils.js';
import { LocationNameFromGPS } from './location_name_from_gps.js'; // Import the new class
import { destroyAllCharts } from './chartManager.js';
import { fetchMergedWeatherData } from './weatherData.js';
import { appendPrediction, loadGtsPrediction } from './prediction.js';
import { loadPredictionSettings } from './predictionSettings.js';
import { loadWinterTreatmentEnabled, loadWinterTreatmentRecommendation } from './winterTreatment.js';
import {
  clearServiceFailure,
  getServiceMessage,
  reportServiceFailure,
  SERVICE_IDS
} from './externalServiceStatus.js';
import {
  createLocationNameCacheStore,
  createWeatherCacheStore,
  getLocationById,
  getLocationsInOrder,
  updateLocation
} from './locationStore.js';

const OPEN_METEO_SOURCE = "open-meteo-weather";

/**
 * Helper to forcibly destroy any leftover chart using a given canvas ID.
 * If no chart is associated, it just does nothing.
 * @param {string} canvasId - The ID of the canvas element.
 */
function destroyIfCanvasInUse(canvasId) {
  const canvas = typeof canvasId === "string"
    ? document.getElementById(canvasId)
    : canvasId;
  if (!canvas) {
    return;
  }
  const existingChart = Chart.getChart(canvas);
  if (existingChart) {
    existingChart.destroy();
  }
}

export class PlotUpdater {
  constructor({
    locationId,
    ortInput,
    datumInput,
    zeitraumSelect,
    ergebnisTextEl,
    hinweisSection,
    gtsPlotContainer,
    tempPlotContainer,
    chartRefs = {},
    locationNameOutput,
    getViewSettings = null
  }) {
    this.displayGeneration = 0;
    this.locationGenerations = new Map();
    this.verbose = false;
    this.locationId = locationId;
    this.ortInput = ortInput;
    this.datumInput = datumInput;
    this.zeitraumSelect = zeitraumSelect;
    this.ergebnisTextEl = ergebnisTextEl;
    this.hinweisSection = hinweisSection;
    this.gtsPlotContainer = gtsPlotContainer;
    this.tempPlotContainer = tempPlotContainer;
    this.locationNameOutput = locationNameOutput; // Assign the new output element
    this.getViewSettings = getViewSettings || (() => {
      const ui = this.getLocation()?.ui || {};
      const colorScheme = ui.gtsColorScheme || "queen";
      const yearRange = colorScheme === "temperature" && ui.gtsRange20Active
        ? 20
        : ui.gtsYearRange || 1;
      return { yearRange, colorScheme };
    });

    // Chart.js object references
    this.chartGTS = chartRefs.chartGTS || null;
    this.chartTemp = chartRefs.chartTemp || null;

    // Arrays used to store daily temps in the [plotStart..endDate] window
    this.filteredTempsDates = [];
    this.filteredTempsData = [];

    this.weatherCacheStore = createWeatherCacheStore(this.locationId);
    this.locationNameCacheStore = createLocationNameCacheStore(this.locationId);
    this.locationFetcher = new LocationNameFromGPS({
      email: 'info.beelot@gmail.com',
      cacheStore: this.locationNameCacheStore
    });
  }

  setLocationId(locationId) {
    this.invalidatePendingDisplay();
    this.locationId = locationId;
    this.weatherCacheStore = createWeatherCacheStore(this.locationId);
    this.locationNameCacheStore = createLocationNameCacheStore(this.locationId);
    this.locationFetcher = new LocationNameFromGPS({
      email: 'info.beelot@gmail.com',
      cacheStore: this.locationNameCacheStore
    });
  }

  getLocation() {
    return getLocationById(this.locationId);
  }

  invalidatePendingDisplay() {
    this.displayGeneration += 1;
  }

  canDisplay() {
    return !this.request || this.request.canDisplay();
  }

  storeCalculations(update) {
    if (!this.request || this.request.canStore()) {
      updateLocation(this.locationId, update);
    }
  }

  /**
   * Main entry point: start an isolated execution for the selected location.
   */
  async run() {
    const locationId = this.locationId;
    const generation = ++this.displayGeneration;
    this.locationGenerations.set(locationId, generation);
    // Each execution owns its caches and intermediate results across every await.
    // Display freshness is global; storage freshness is specific to the location.
    const execution = new PlotUpdater(this);
    execution.verbose = this.verbose;
    const viewSettings = this.getViewSettings();
    execution.request = Object.freeze({
      timeframe: this.zeitraumSelect.value,
      date: this.datumInput.value,
      yearRange: viewSettings.yearRange || 1,
      colorScheme: viewSettings.colorScheme || "queen",
      showMinimumTemps: viewSettings.showMinimumTemps === true,
      predictionSettings: Object.freeze(loadPredictionSettings()),
      winterTreatmentEnabled: loadWinterTreatmentEnabled(),
      canDisplay: () => this.displayGeneration === generation,
      canStore: () => this.locationGenerations.get(locationId) === generation
    });
    return execution.executeRun();
  }

  async executeRun() {
    try {
      destroyAllCharts();
      const location = this.getLocation();
      if (!location) {
        return;
      }
      // Step 1) Validate lat/lon input
      if (!this.step1CheckLatLon(location)) return;

      // Step 2) Create local "today midnight"
      const localTodayMidnight = this.step2CreateLocalTodayMidnight();

      // Step 3) Get end date & ensure it's not in the future
      const endDate = this.step3GetEndDate(localTodayMidnight);
      if (!endDate) return;

      // Step 4) Parse lat/lon
      const { lat, lon } = this.step4ParseLatLon(location);
      this.currentLat = lat;
      this.currentLon = lon;

      // Fetch and display location name
      this.step4aFetchAndDisplayLocationName(lat, lon).catch((error) => {
        console.error("[PlotUpdater] Location name lookup failed:", error);
      });

      // Step 5) Date range logic
      const { plotStartDate } = this.step5ComputeDateRange(endDate);
      this.currentPlotStartDate = plotStartDate;

      // Step 6) fetchStartDate & recentStartDate
      const { fetchStartDate, recentStartDate } = this.step6ComputeFetchDates(endDate);

      debugEvent("plot.start", {
        site: this.locationId, start: formatDateLocal(plotStartDate), end: formatDateLocal(endDate),
        years: this.request.yearRange, minimum: this.request.showMinimumTemps,
        forecastYears: this.request.predictionSettings?.historyYears,
        forecastDays: this.request.predictionSettings?.horizonDays
      });
      // Step 7) fetch data
      const { allDates, allTemps, provisional } = await this.step7FetchAllData(
        lat, lon, fetchStartDate, endDate, recentStartDate
      );
      if (this.canDisplay()) clearServiceFailure(OPEN_METEO_SOURCE);
      if (this.canDisplay() && this.ergebnisTextEl) {
        this.ergebnisTextEl.classList.remove("service-error-text");
      }
      if (allDates.length === 0) return;

      // Step 8) GTS calculations
      const gtsResults = this.step8CalculateGTS(allDates, allTemps);
      debugGts(this.locationId, allDates, allTemps, gtsResults);
      // Step 9) Filter GTS to [plotStartDate..endDate]
      const filteredResults = this.step9FilterGTS(gtsResults, plotStartDate, endDate);
      this.latestFilteredResults = filteredResults;

      // Step 10) If empty, bail
      if (filteredResults.length === 0) {
        if (this.canDisplay()) this.step10CheckIfEmpty(filteredResults, endDate);
        return;
      }

      // Step 11) Filter daily temps
      this.step11FilterDailyTemps(allDates, allTemps, plotStartDate, endDate);

      // Keep valid inactive-location results, independently of display freshness.
      this.storeCalculations((current) => {
        current.calculations.gtsResults = gtsResults;
        current.calculations.filteredResults = filteredResults;
        current.calculations.temps = {
          dates: [...this.filteredTempsDates],
          values: [...this.filteredTempsData]
        };
        current.calculations.lastGtsKey = `${formatDateLocal(endDate)}|${this.request.timeframe}`;
      });
      if (!this.canDisplay()) return;

      // Step 12) Update text
      this.step12UpdateErgebnisText(gtsResults, endDate, provisional);

      // Step 13) Destroy old charts
      this.step13DestroyOldCharts();

      // Keep the observed plots usable even when a reference year is unavailable.
      try {
        this.prediction = await loadGtsPrediction(
          lat, lon, gtsResults, endDate, this.request.predictionSettings,
          this.weatherCacheStore, () => this.canDisplay()
        );
      } catch (error) {
        debugEvent("prediction.error", { site: this.locationId });
        console.warn('[prediction] Historical prediction unavailable.', error);
        this.prediction = { points: [], error: error.message };
      }
      if (!this.canDisplay()) return;

      // Step 14) GTS chart creation
      let chartReady = false;
      try {
        await this.step14CreateGTSChart(lat, lon, plotStartDate, endDate, filteredResults);
        if (!this.canDisplay()) return;
        chartReady = true;
        await this.step14bUpdateGtsComparison();
      } catch (error) {
        if (!isOpenMeteoError(error)) throw error;
        if (!this.canDisplay()) return;
        debugEvent("comparison.yearsUnavailable", { site: this.locationId });
        if (!chartReady) {
          await this.step14CreateGTSChart(lat, lon, plotStartDate, endDate, filteredResults, 1);
        }
        if (!this.canDisplay()) return;
        this.renderComparisons(t("Für den Vergleich fehlen Wetterdaten der Vorjahre."));
      }
      if (!this.canDisplay()) return;

      // Step 15) Temp chart creation
      await this.step15CreateTemperatureChart(endDate);
      if (!this.canDisplay()) return;

      // Step 16) Update hints
      this.winterTreatment = null;
      if (this.request.winterTreatmentEnabled) {
        try {
          this.winterTreatment = await loadWinterTreatmentRecommendation(
            lat, lon, endDate, this.weatherCacheStore, localTodayMidnight
          );
        } catch (error) {
          debugEvent("winter.error", { site: this.locationId });
          console.warn('[winterTreatment] Frost data unavailable.', error);
          this.winterTreatment = { error: error.message };
        }
      }
      if (!this.canDisplay()) return;
      await this.step16UpdateHinweisSection(gtsResults, endDate);
      if (this.canDisplay()) return this.winterTreatment;

    } catch (err) {
      debugEvent("plot.error", { site: this.locationId, weather: isOpenMeteoError(err) });
      if (!this.canDisplay()) return;
      if (err && typeof err.message === "string" && err.message.includes("Canvas is already in use")) {
        return;
      }
      if (isOpenMeteoError(err)) {
        this.showWeatherServiceMessage();
        return;
      }
      this.ergebnisTextEl.textContent = t("Ein Fehler ist aufgetreten. Bitte versuche es später erneut.");
      if (this.hinweisSection) {
        this.hinweisSection.innerHTML = `<h2>${t("Imkerliche Information")}</h2>`;
        const errorLine = document.createElement("p");
        errorLine.style.color = "var(--text-danger-color)";
        const message = err && typeof err.message === "string"
          ? err.message
          : t("Unbekannter Fehler");
        errorLine.textContent = t("Es ist ein Fehler aufgetreten: ") + message;
        this.hinweisSection.appendChild(errorLine);
      }
    }
  }

  showWeatherServiceMessage() {
    reportServiceFailure(SERVICE_IDS.OPEN_METEO, OPEN_METEO_SOURCE);
    if (this.ergebnisTextEl) {
      this.ergebnisTextEl.textContent = getServiceMessage(SERVICE_IDS.OPEN_METEO);
      this.ergebnisTextEl.classList.add("service-error-text");
    }
  }

  // === Steps 1..16 below ===

  /**
   * Step 1: Validate latitude and longitude input.
   * @returns {boolean} - True if valid, false otherwise.
   */
  // plotUpdater.js, inside step1CheckLatLon():
  step1CheckLatLon(location) {
    if (!location.coordinates) {
      this.ergebnisTextEl.innerHTML = `
        <span style="font-weight: normal; color: #202020;">${t("Die")} <a href="components/faq.html" class="unstyled-link">${t("Grünland-Temperatur-Summe")}</a> ${t("wird berechnet wenn ein Ort ausgewählt ist.")}</span>`;

      if (this.chartGTS) {
        this.chartGTS.destroy();
        this.chartGTS = null;
      }
      if (this.chartTemp) {
        this.chartTemp.destroy();
        this.chartTemp = null;
      }

      if (this.hinweisSection) {
        this.hinweisSection.innerHTML = `<h2>${t("Imkerliche Information")}</h2>
          <p style="color: var(--text-muted-color);">${t("Kein Standort definiert.")}</p>`;
      }
      return false;
    }
    return true;
  }

  /**
   * Step 2: Create a Date object representing today's date at local midnight.
   * @returns {Date} - The Date object.
   */
  step2CreateLocalTodayMidnight() {
    const now = new Date();
    return new Date(now.getFullYear(), now.getMonth(), now.getDate(), 0, 0, 0, 0);
  }

  /**
   * Step 3: Get the selected end date and ensure it's not in the future.
   * @param {Date} localTodayMidnight - Today's date at local midnight.
   * @returns {Date|null} - The validated end date or null if invalid.
   */
  step3GetEndDate(localTodayMidnight) {
    const endDate = parseDateStringLocal(this.request.date);
    if (!isValidDate(endDate)) {
      return null;
    }
    if (endDate.getFullYear() < HISTORICAL_DATA_START_YEAR) {
      return null;
    }
    if (endDate.getTime() > localTodayMidnight.getTime()) {
      alert(t("Das Datum darf nicht in der Zukunft liegen."));
      const formattedDate = formatDateLocal(localTodayMidnight);
      this.datumInput.value = formattedDate;
      this.datumInput.max = formattedDate;
      return null;
    }
    return endDate;
  }

  /**
   * Step 4: Parse latitude and longitude from the input field.
   * @returns {Object} - An object containing latitude and longitude.
   */
  step4ParseLatLon(location) {
    return {
      lat: location.coordinates.lat,
      lon: location.coordinates.lon
    };
  }

  /**
   * Step 4a: Fetch and display the location name based on latitude and longitude.
   * @param {number} lat - Latitude.
   * @param {number} lon - Longitude.
   */
  async step4aFetchAndDisplayLocationName(lat, lon) {
    if (this.locationNameOutput) {
      this.locationNameOutput.textContent = t("Standortname wird ermittelt...");
      this.locationNameOutput.classList.remove("service-error-text");
      const address = this.getLocation()?.ui?.address;
      if (address?.postalCenter && address.postalCode) {
        const area = [address.postalCode, address.city, displayCountry(address.country)].filter(Boolean);
        this.locationNameOutput.textContent = t("PLZ-Schwerpunkt: ") + area.join(", ");
        return;
      }
      const locationName = await this.locationFetcher.getLocationName(lat, lon);
      if (locationName === null) {
        if (this.canDisplay()) {
          this.locationNameOutput.textContent = getServiceMessage(SERVICE_IDS.NOMINATIM);
          this.locationNameOutput.classList.add("service-error-text");
        }
        return;
      }
      if (this.canDisplay()) {
        this.locationNameOutput.textContent = t("In der Nähe von: ") + locationName;
      }
      this.storeCalculations((current) => {
        current.calculations.locationLabel = locationName;
      });
    }
  }

  /**
   * Step 5: Compute the date range based on the selected end date.
   * @param {Date} endDate - The selected end date.
   * @returns {Object} - An object containing plotStartDate.
   */
  step5ComputeDateRange(endDate) {
    return { plotStartDate: computeStartDate(endDate, this.request.timeframe) };
  }

  /**
   * Step 6: Compute fetch start date and recent start date based on the end date.
   * @param {Date} endDate - The selected end date.
   * @returns {Object} - An object containing fetchStartDate and recentStartDate.
   */
  step6ComputeFetchDates(endDate) {
    const fetchStartDate = new Date(endDate.getFullYear(), 0, 1, 0, 0, 0, 0);
    let recentStartDate;
    if (endDate.getTime() - fetchStartDate.getTime() <= 30 * 86400000) {
      recentStartDate = new Date(fetchStartDate);
    } else {
      recentStartDate = new Date(endDate);
      recentStartDate.setDate(recentStartDate.getDate() - 30);
    }
    return { fetchStartDate, recentStartDate };
  }

  /**
   * Step 7: Fetch all necessary data (historical and recent).
   * @param {number} lat - Latitude.
   * @param {number} lon - Longitude.
   * @param {Date} fetchStartDate - Start date for fetching data.
   * @param {Date} endDate - End date for fetching data.
   * @param {Date} recentStartDate - Start date for recent data.
   * @returns {Promise<Object>} - Daily temperatures and their provisional status.
   */
  async step7FetchAllData(lat, lon, fetchStartDate, endDate, recentStartDate) {
    const weather = await fetchMergedWeatherData(
      lat,
      lon,
      fetchStartDate,
      endDate,
      recentStartDate,
      this.weatherCacheStore
    );

    if (weather.allTemps.length === 0 && this.canDisplay()) {
      alert(t("Keine Daten gefunden. Anderen Ort oder anderes Datum wählen."));
    }

    return weather;
  }

  /**
   * Step 8: Calculate GTS based on all dates and temperatures.
   * @param {Array<string>} allDates - Array of date strings.
   * @param {Array<number>} allTemps - Array of temperature values.
   * @returns {Array<Object>} - Array of GTS results.
   */
  step8CalculateGTS(allDates, allTemps) {
    return calculateGTS(allDates, allTemps);
  }

  /**
   * Step 9: Filter GTS results to the desired date range.
   * @param {Array<Object>} gtsResults - Array of GTS results.
   * @param {Date} plotStartDate - Start date for plotting.
   * @param {Date} endDate - End date for plotting.
   * @returns {Array<Object>} - Filtered GTS results.
   */
  step9FilterGTS(gtsResults, plotStartDate, endDate) {
    // Create a new Date object set to the end of the endDate day
    const endOfDay = new Date(endDate);
    endOfDay.setHours(23, 59, 59, 999); // Set to 23:59:59.999

    return gtsResults.filter(r => {
      const d = parseDateStringLocal(r.date);
      return d && d >= plotStartDate && d <= endOfDay;
    });
  }

  /**
   * Step 10: Check if filtered results are empty and handle accordingly.
   * @param {Array<Object>} filteredResults - Filtered GTS results.
   * @param {Date} endDate - End date for reference in messages.
   * @returns {boolean} - True if results are not empty, false otherwise.
   */
  step10CheckIfEmpty(filteredResults, endDate) {
    if (filteredResults.length === 0) {
      const formattedDate = formatDateLocal(endDate);
      this.ergebnisTextEl.innerHTML = `
        <span style="color: #700000;">
          ${t("Für den {date} liegen noch keine Daten zur Berechnung der Grünland-Temperatur-Summe vor.", { date: formattedDate })}
        </span>
      `;

      if (this.chartGTS) {
        this.chartGTS.destroy();
        this.chartGTS = null;
      }
      if (this.chartTemp) {
        this.chartTemp.destroy();
        this.chartTemp = null;
      }
      if (this.hinweisSection) {
        this.hinweisSection.innerHTML = `<h2>${t("Imkerliche Information")}</h2>
          <p style="color: var(--text-muted-color);">${t("Keine ausreichenden Daten zur Berechnung vorhanden.")}</p>`;
      }
      return false;
    }
    return true;
  }

  /**
   * Step 11: Filter daily temperatures based on the plot date range.
   * @param {Array<string>} allDates - Array of all date strings.
   * @param {Array<number>} allTemps - Array of all temperature values.
   * @param {Date} plotStartDate - Start date for plotting.
   * @param {Date} endDate - End date for plotting.
   */
  step11FilterDailyTemps(allDates, allTemps, plotStartDate, endDate) {
    // 1) Define an endOfDay that matches your GTS logic
    const endOfDay = new Date(endDate);
    endOfDay.setHours(23, 59, 59, 999);

    // 2) Filter using endOfDay
    this.filteredTempsDates = [];
    this.filteredTempsData = [];
    for (let i = 0; i < allDates.length; i++) {
      const d = parseDateStringLocal(allDates[i]);
      if (d && d >= plotStartDate && d <= endOfDay) {
        this.filteredTempsDates.push(allDates[i]);
        this.filteredTempsData.push(allTemps[i]);
      }
     }
  }

  /**
   * Step 12: Update the result text based on GTS results.
   * @param {Array<Object>} gtsResults - Array of GTS results.
   * @param {Date} endDate - End date for reference in messages.
   * @param {boolean} provisional - Whether forecast data filled any gaps in this total.
   */
  step12UpdateErgebnisText(gtsResults, endDate, provisional = false) {
    // Use Intl.DateTimeFormat for stable long date output across browsers.
    const formattedDate = new Intl.DateTimeFormat(locale, {
      day: "2-digit",
      month: "long",
      year: "numeric"
    }).format(endDate);
    const localTodayStr = formatDateLocal(new Date());
    const lastGTS = gtsResults.length
      ? gtsResults[gtsResults.length - 1].gts
      : 0;
    this.currentGtsValue = lastGTS;
    this.currentEndDate = endDate;

    const isToday = formatDateLocal(endDate) === localTodayStr;
    const dateColor = isToday ? "#206020" : "#802020";
    const dateWeight = "bold";
    const betragenStr = isToday ? t("beträgt") : t("betrug");

    const heuteButtonHtml = isToday
      ? ""
      : `
        <br />
        <button id="ergebnis-heute" type="button">${t("heute")}</button>
      `;

    this.ergebnisTextEl.innerHTML = `
      <span style="font-weight: normal; color: #202020;">${t("Die")} <a href="components/faq.html" class="unstyled-link">${t("Grünland-Temperatur-Summe")}</a> ${t("am")} </span>
      <span style="font-weight: ${dateWeight}; color: ${dateColor};">${formattedDate}</span>
      <span style="font-weight: normal; color: #202020;"> ${betragenStr} </span>
      <span style="font-weight: bold; color: darkgreen;">${lastGTS.toLocaleString(locale, { useGrouping: false, minimumFractionDigits: 2, maximumFractionDigits: 2 })}</span>
      <span class="gts-unit-tooltip" title="${t("Einheit der Grünland-Temperatur-Summe: Grad-Tage (°C·d)")}">°Cd</span>
      ${provisional ? `<small>${t("(vorläufig, mit Vorhersagedaten)")}</small>` : ""}
      ${heuteButtonHtml}
      <span id="gts-year-comparison"></span>
    `;
  }

  /**
   * Step 13: Destroy old charts to prevent Canvas reuse issues.
   */
  step13DestroyOldCharts() {
    // Forcibly destroy leftover charts
    destroyIfCanvasInUse("plot-canvas");
    destroyIfCanvasInUse("temp-plot");

    if (this.chartGTS) {
      this.chartGTS = null;
    }
    if (this.chartTemp) {
      this.chartTemp = null;
    }
  }

  /**
   * Step 14: Create the GTS chart based on user preferences.
   * @param {number} lat - Latitude.
   * @param {number} lon - Longitude.
   * @param {Date} plotStartDate - Start date for plotting.
   * @param {Date} endDate - End date for plotting.
   * @param {Array<Object>} filteredResults - Filtered GTS results.
   * @param {number} yearRange - Number of years, falling back to one if reference data is missing.
   */
  async step14CreateGTSChart(lat, lon, plotStartDate, endDate, filteredResults, yearRange = this.request.yearRange) {
    const viewKey = this.buildGtsViewKey(endDate);
    if (this.gtsPlotContainer.style.display === "none") {
      return;
    }

    const predictionEnabled = this.request.predictionSettings?.showPrediction === true;
    const prediction = predictionEnabled ? this.prediction : null;
    const plottedResults = appendPrediction(filteredResults, prediction);
    const historicalEndDate = prediction?.points?.length
      ? parseDateStringLocal(prediction.points[prediction.points.length - 1].date) : endDate;
    if (yearRange > 1) {
      let multiYearData;
      const selectedYear = endDate.getFullYear();
      if (yearRange === 20 && this.request.colorScheme === "temperature") {
        // Use the selected year as anchor for the full-year range.
        multiYearData = await buildFullYearData(
          lat,
          lon,
          selectedYear,
          yearRange,
          plotStartDate,
          endDate,
          this.weatherCacheStore,
          filteredResults,
          historicalEndDate
        );
      } else {
        multiYearData = await buildYearData(
          lat,
          lon,
          plotStartDate,
          endDate,
          filteredResults,
          yearRange,
          this.weatherCacheStore,
          historicalEndDate
        );
      }
      this.storeMultiYearData(viewKey, multiYearData);
      // Only the selected year's future is predicted; past years use observations.
      if (prediction?.points?.length) {
        multiYearData = multiYearData.map(item => item.year === selectedYear ? {
          ...item,
          predictionStartIndex: item.gtsValues.length,
          labels: [...item.labels, ...prediction.points.map(point => {
            const date = parseDateStringLocal(point.date);
            return `${date.getDate()}.${date.getMonth() + 1}`;
          })],
          gtsValues: [...item.gtsValues, ...prediction.points.map(point => point.gts)]
        } : item);
      }
      const gtsStats = this.computeStatsFromMultiYear(multiYearData);
      this.storeAxisStats("gts", endDate, gtsStats);
      const yRange = this.computeGlobalYRange("gts", this.buildGtsViewKey(endDate));
      if (!this.canDisplay()) return;
      this.chartGTS = plotMultipleYearData(multiYearData, yRange, this.request.colorScheme, predictionEnabled);
    } else {
      const gtsStats = this.computeStatsFromValues(plottedResults.map((item) => item.gts));
      this.storeAxisStats("gts", endDate, gtsStats);
      const yRange = this.computeGlobalYRange("gts", this.buildGtsViewKey(endDate));
      this.chartGTS = plotData(plottedResults, yRange, this.request.colorScheme, predictionEnabled);
    }
  }

  async step14bUpdateGtsComparison() {
    if (!this.ergebnisTextEl) {
      return;
    }
    const comparisonEl = this.ergebnisTextEl.querySelector("#gts-year-comparison");
    if (comparisonEl) {
      comparisonEl.innerHTML = "";
    }
    if (!Number.isFinite(this.currentGtsValue) || !(this.currentEndDate instanceof Date)) {
      return;
    }
    if (!comparisonEl) {
      return;
    }
    const viewKey = this.buildGtsViewKey(this.currentEndDate);
    let resolvedData = this.getCachedMultiYearData(viewKey);
    if (!Array.isArray(resolvedData)) {
      if (this.currentPlotStartDate instanceof Date && Array.isArray(this.latestFilteredResults)) {
        resolvedData = await buildYearData(
          this.currentLat,
          this.currentLon,
          this.currentPlotStartDate,
          this.currentEndDate,
          this.latestFilteredResults,
          3,
          this.weatherCacheStore
        );
        this.storeMultiYearData(viewKey, resolvedData);
      } else {
        return;
      }
    }
    const currentYear = this.currentEndDate.getFullYear();
    const comparisonYears = [currentYear - 1, currentYear - 2];
    const currentDayIndex = this.getDayOfYear(this.currentEndDate);
    const comparisons = [];

    const findMatchIndex = (entry) => {
      if (!entry || !Array.isArray(entry.gtsValues)) {
        return -1;
      }
      for (let i = 0; i < entry.gtsValues.length; i++) {
        if (Number(entry.gtsValues[i]) >= this.currentGtsValue) {
          return i;
        }
      }
      return -1;
    };

    for (const year of comparisonYears) {
      const entry = resolvedData.find((item) => item.year === year);
      if (!entry || !Array.isArray(entry.gtsValues) || !Array.isArray(entry.labels)) {
        continue;
      }
      let matchIndex = findMatchIndex(entry);
      let labelSource = entry;
      if (matchIndex <= 0) {
        const fullEntry = await this.getFullYearEntry(year);
        if (fullEntry) {
          const fullMatchIndex = findMatchIndex(fullEntry);
          if (fullMatchIndex !== -1) {
            matchIndex = fullMatchIndex;
            labelSource = fullEntry;
          }
        }
      }
      if (matchIndex === -1) {
        continue;
      }
      const label = labelSource.labels[matchIndex];
      const dateForYear = this.parseLabelDate(label, year);
      if (!dateForYear) {
        continue;
      }
      const dayIndex = this.getDayOfYear(dateForYear);
      const deltaDays = currentDayIndex - dayIndex;
      const referenceYear = year;
      if (Math.abs(deltaDays) < 2) {
        comparisons.push({ year: referenceYear, relation: "equal" });
      } else if (deltaDays < 0) {
        comparisons.push({ year: referenceYear, relation: "faster", delta: Math.abs(deltaDays) });
      } else {
        comparisons.push({ year: referenceYear, relation: "slower", delta: deltaDays });
      }
    }

    let comparisonHtml = "";
    if (comparisons.length > 0) {
      const orderedComparisons = comparisons.slice().sort((a, b) => a.year - b.year);
      const parts = orderedComparisons.map((item, index) => {
        const prefix = index === 0 ? t("Gegenüber") : t("gegenüber");
        if (item.relation === "equal") {
          return t("{prefix} {year} etwa gleich", { prefix, year: item.year });
        }
        const speedWord = item.relation === "faster" ? "schneller" : "langsamer";
        return t("{prefix} {year} um {days} Tage {speed}", {
          prefix, year: item.year, days: item.delta, speed: t(speedWord)
        });
      });
      const sentence = `<strong>${t("Vegetationsentwicklung {year}:", { year: currentYear })}</strong><br>${parts.join(",<br>")}.`;
      comparisonHtml = `<span class="gts-comparison-spacer"></span><span class="gts-comparison">${sentence}</span>`;
    }

    if (this.canDisplay()) this.renderComparisons(comparisonHtml);
  }

  renderComparisons(comparisonHtml) {
    const comparisonEl = this.ergebnisTextEl?.querySelector("#gts-year-comparison");
    if (!comparisonEl) return;
    comparisonEl.innerHTML = comparisonHtml ? `<br>${comparisonHtml}` : "";
    const sites = document.createElement("span");
    sites.id = "gts-location-comparison";
    sites.dataset.date = formatDateLocal(this.currentEndDate);
    sites.dataset.site = this.locationId;
    comparisonEl.append(sites);
    this.refreshLocationComparison(this.currentEndDate);
  }

  // Background weather requests may finish after the active chart is drawn.
  refreshLocationComparison(endDate) {
    const sites = this.ergebnisTextEl?.querySelector("#gts-location-comparison");
    if (!sites || sites.dataset.date !== formatDateLocal(endDate) || sites.dataset.site !== this.locationId) return;
    const lines = this.locationComparisonLines(endDate);
    const breakBefore = sites.previousElementSibling ? "" : "<br>";
    sites.innerHTML = lines.length
      ? `${breakBefore}<span class="gts-comparison-spacer"></span><span class="gts-comparison"><strong>${t("GTS im Standortvergleich:")}</strong><br>${lines.join("<br>")}</span>`
      : "";
  }

  getCachedMultiYearData(viewKey) {
    const location = this.getLocation();
    if (!location || !location.calculations || !location.calculations.gtsYearCurves) {
      return null;
    }
    if (location.calculations.gtsYearCurves[viewKey]) {
      return location.calculations.gtsYearCurves[viewKey];
    }
    const keyParts = viewKey.split("|");
    if (keyParts.length < 2) {
      return null;
    }
    const baseKey = `${keyParts[0]}|${keyParts[1]}|`;
    const candidates = Object.keys(location.calculations.gtsYearCurves)
      .filter((key) => key.startsWith(baseKey))
      .map((key) => location.calculations.gtsYearCurves[key])
      .filter((entry) => Array.isArray(entry));
    return candidates.length > 0 ? candidates[0] : null;
  }

  async getFullYearEntry(year) {
    const fullKey = `full-${year}`;
    const cached = this.getCachedMultiYearData(fullKey);
    if (Array.isArray(cached) && cached.length > 0) {
      return cached[0];
    }
    const baseStartDate = new Date(year, 0, 1);
    const baseEndDate = new Date(year, 11, 31);
    const data = await buildFullYearData(
      this.currentLat,
      this.currentLon,
      year,
      1,
      baseStartDate,
      baseEndDate,
      this.weatherCacheStore
    );
    if (Array.isArray(data) && data.length > 0) {
      this.storeMultiYearData(fullKey, data);
      return data[0];
    }
    return null;
  }

  storeMultiYearData(viewKey, multiYearData) {
    if (!Array.isArray(multiYearData)) {
      return;
    }
    this.storeCalculations((current) => {
      if (!current.calculations.gtsYearCurves) {
        current.calculations.gtsYearCurves = {};
      }
      current.calculations.gtsYearCurves[viewKey] = multiYearData;
    });
  }

  getDayOfYear(dateObj) {
    const start = Date.UTC(dateObj.getFullYear(), 0, 1);
    const current = Date.UTC(dateObj.getFullYear(), dateObj.getMonth(), dateObj.getDate());
    const diff = current - start;
    return Math.floor(diff / 86400000) + 1;
  }

  parseLabelDate(label, year) {
    if (typeof label !== "string") {
      return null;
    }
    const parts = label.split(".");
    if (parts.length < 2) {
      return null;
    }
    const day = parseInt(parts[0], 10);
    const month = parseInt(parts[1], 10);
    if (!Number.isFinite(day) || !Number.isFinite(month)) {
      return null;
    }
    return new Date(year, month - 1, day);
  }

  getUtcDayStamp(dateObj) {
    return Date.UTC(dateObj.getFullYear(), dateObj.getMonth(), dateObj.getDate());
  }

  locationComparisonLines(endDate) {
    const date = formatDateLocal(endDate);
    const sites = getLocationsInOrder().flatMap(location => {
      const curve = location.calculations?.gtsResults;
      if (location.ui?.selectedDate !== date || !Array.isArray(curve)) return [];
      // A background refresh may still hold the previous day's data.
      const total = curve.find(point => point.date === date)?.gts;
      if (!Number.isFinite(total) || total <= 10) return [];
      // Bind each occurrence to the site, even when two sites have the same name.
      const label = this.escapeHtml(displayLocation(location.name || t("Standort")));
      const name = `<span data-gts-location="${this.escapeHtml(location.id)}">${label}</span>`;
      return [{ id: location.id, name, curve, total }];
    });
    const current = sites.find(site => site.id === this.locationId);
    if (!current) return [];

    const lines = [];
    const equal = [];
    const format = new Intl.NumberFormat(locale, { maximumFractionDigits: 2 });
    for (const other of sites) {
      if (other === current) continue;
      const difference = Math.abs(current.total - other.total);
      if (difference === 0) {
        debugEvent("comparison.equal", {
          site: current.id, other: other.id, date, total: current.total, otherTotal: other.total
        });
        equal.push(other.name);
        continue;
      }

      // Each pair has its own reference curve. A third site's temperature
      // history must never affect when these two sites crossed a threshold.
      const [higher, lower] = current.total > other.total ? [current, other] : [other, current];
      const values = { higher: higher.name, lower: lower.name, difference: format.format(difference) };
      if (difference < 1) {
        debugEvent("comparison.close", {
          site: current.id, other: other.id, date, total: current.total, otherTotal: other.total
        });
        lines.push(t("{higher} und {lower} sind fast gleichauf ({higher} liegt um {difference} °Cd höher).", values));
        continue;
      }
      const crossing = higher.curve.find(point =>
        point.date <= date && Number.isFinite(point.gts) && point.gts >= lower.total
      );
      const reached = parseDateStringLocal(crossing?.date);
      if (!reached) continue;
      const days = (this.getUtcDayStamp(endDate) - this.getUtcDayStamp(reached)) / 86400000;
      debugEvent("comparison.result", {
        site: current.id, other: other.id, date, total: current.total, otherTotal: other.total,
        higher: higher.id, crossing: crossing.date, days
      });
      if (days === 0) {
        lines.push(t("{higher} liegt um {difference} °Cd über {lower}.", values));
      } else {
        const interval = days === 1 ? t("1 Tag früher") : t("{days} Tage früher", { days });
        lines.push(t("{higher} (+{difference} °Cd) erreichte die GTS von {lower} am {date} ({interval}).", {
          ...values, date: shortDate(reached), interval
        }));
      }
    }
    if (equal.length) {
      lines.push(t("{current} ist gleichauf mit {targets}.", {
        current: current.name, targets: equal.join(t(" und "))
      }));
    }
    return lines;
  }

  escapeHtml(value) {
    return String(value)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  /**
   * Step 15: Create the Temperature chart.
   */
  async step15CreateTemperatureChart(endDate) {
    if (this.tempPlotContainer.style.display === "none") {
      return;
    }
    const status = document.getElementById('minimum-temperature-status');
    if (status) {
      status.hidden = true;
      status.textContent = '';
    }
    let minimumTemps = null;
    if (this.request.showMinimumTemps) {
      try {
        const { recentStartDate } = this.step6ComputeFetchDates(endDate);
        const weather = await fetchMergedWeatherData(
          this.currentLat, this.currentLon, this.currentPlotStartDate, endDate,
          new Date(Math.max(this.currentPlotStartDate.getTime(), recentStartDate.getTime())),
          this.weatherCacheStore, new Date(), 'temperature_2m_min'
        );
        if (!this.canDisplay()) return;
        const minimaByDate = new Map(weather.allDates.map((date, index) => [date, weather.allTemps[index]]));
        minimumTemps = this.filteredTempsDates.map(date => minimaByDate.get(date) ?? null);
      } catch (error) {
        if (!this.canDisplay()) return;
        console.warn('[temperature] Daily minima unavailable.', error);
        if (status) {
          status.textContent = t('Tagesminimaltemperaturen konnten nicht geladen werden. Bitte erneut versuchen.');
          status.hidden = false;
        }
      }
    }
    const tempStats = this.computeStatsFromValues([
      ...this.filteredTempsData, ...(minimumTemps || [])
    ]);
    this.storeAxisStats("temp", endDate, tempStats);
    const yRange = this.computeGlobalYRange("temp", this.buildTempViewKey(endDate));
    this.chartTemp = minimumTemps
      ? plotDailyTemps(this.filteredTempsDates, this.filteredTempsData, yRange, minimumTemps)
      : plotDailyTemps(this.filteredTempsDates, this.filteredTempsData, yRange);
  }

  /**
   * Step 16: Update the hints section with relevant information.
   * @param {Array<Object>} gtsResults - Array of GTS results.
   * @param {Date} endDate - End date for reference in messages.
   */
  async step16UpdateHinweisSection(gtsResults, endDate) {
    await updateHinweisSection(gtsResults, endDate, {
      prediction: this.prediction,
      settings: this.request.predictionSettings,
      winterTreatment: this.winterTreatment
    });
  }

  buildGtsViewKey(endDate) {
    const dateKey = formatDateLocal(endDate);
    const settings = this.request.predictionSettings;
    const forecastKey = settings?.showPrediction
      ? `|prediction:${settings.historyYears}:${settings.horizonDays}` : '';
    return `${dateKey}|${this.request.timeframe}|${this.request.yearRange}${forecastKey}`;
  }

  buildTempViewKey(endDate) {
    const dateKey = endDate ? formatDateLocal(endDate) : (this.request.date || "");
    return `${dateKey}|${this.request.timeframe}${this.request.showMinimumTemps ? '|minimum' : ''}`;
  }

  computeStatsFromValues(values) {
    let min = Infinity;
    let max = -Infinity;
    let count = 0;
    values.forEach((value) => {
      if (!Number.isFinite(value)) {
        return;
      }
      min = Math.min(min, value);
      max = Math.max(max, value);
      count += 1;
    });
    if (count === 0) {
      return null;
    }
    return { min, max, count };
  }

  computeStatsFromMultiYear(multiYearData) {
    const allValues = [];
    multiYearData.forEach((entry) => {
      if (Array.isArray(entry.gtsValues)) {
        allValues.push(...entry.gtsValues);
      }
    });
    return this.computeStatsFromValues(allValues);
  }

  storeAxisStats(chartType, endDate, stats) {
    if (!stats) {
      return;
    }
    const key = chartType === "gts" ? this.buildGtsViewKey(endDate) : this.buildTempViewKey();
    this.storeCalculations((current) => {
      if (!current.calculations.axisStats) {
        current.calculations.axisStats = {};
      }
      current.calculations.axisStats[chartType] = {
        key,
        min: stats.min,
        max: stats.max,
        count: stats.count
      };
    });
  }

  computeGlobalYRange(chartType, viewKey) {
    const locations = getLocationsInOrder();
    let min = Infinity;
    let max = -Infinity;
    let totalCount = 0;

    locations.forEach((location) => {
      const stats = location.calculations.axisStats && location.calculations.axisStats[chartType];
      if (!stats || stats.key !== viewKey) {
        return;
      }
      if (!Number.isFinite(stats.min) || !Number.isFinite(stats.max)) {
        return;
      }
      min = Math.min(min, stats.min);
      max = Math.max(max, stats.max);
      totalCount += stats.count || 0;
    });

    if (!Number.isFinite(min) || !Number.isFinite(max) || totalCount === 0) {
      return null;
    }
    const numericMin = Number(min);
    const numericMax = Number(max);
    const roundedMin = Math.floor(numericMin / 10) * 10;
    const roundedMax = Math.ceil(numericMax / 10) * 10;
    return { min: roundedMin, max: roundedMax };
  }
}
