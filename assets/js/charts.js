// --- FILE: /home/fridtjofstein/privat/beelot/assets/js/charts.js ---

import { t } from "./i18n.js";
import { formatDateLocal, formatDayMonth, parseDateStringLocal } from './utils.js';
import { createChart } from './chartManager.js';

const tagPlotType = (chart, plotType, exportDates = []) => {
    if (chart) {
        chart.beelotPlotType = plotType;
        chart.beelotExportDates = exportDates;
    }
    return chart;
};

const buildExportDatesForYear = (labels, year) => labels.map((label) => {
    if (typeof label !== "string") {
        return null;
    }
    const match = label.match(/^(\d{1,2})\.(\d{1,2})$/);
    if (!match) {
        return null;
    }
    const month = String(Number(match[2])).padStart(2, "0");
    const day = String(Number(match[1])).padStart(2, "0");
    const value = `${year}-${month}-${day}`;
    return parseDateStringLocal(value) ? value : null;
});

/**
 * @module charts
 * Funktionen zum Plotten von Daten (GTS- und Temperatur-Plot)
 * und Farbgebung nach Imker-Farben
 */

// Existing function to pick color for a given year
export function beekeeperColor(year) {
    const remainder = ((year % 5) + 5) % 5;
    const colorMap = {
        0: "blue",              // YYYY % 5 == 0 -> BLUE
        1: "rgb(150, 150, 150)", // YYYY % 5 == 1 -> WHITE (light gray)
        2: "#ddaa00",           // YYYY % 5 == 2 -> YELLOW
        3: "red",               // YYYY % 5 == 3 -> RED
        4: "green"              // YYYY % 5 == 4 -> GREEN
    };
    return colorMap[remainder];
}

const isMobileLayout = () => (
    typeof window !== "undefined"
    && typeof window.matchMedia === "function"
    && window.matchMedia("(max-width: 480px)").matches
);

const isSmallMobileLayout = () => (
    typeof window !== "undefined"
    && typeof window.matchMedia === "function"
    && window.matchMedia("(max-width: 360px)").matches
);

const MINIMUM_TEMPERATURE_LIGHT_BLUE = '#8080ff';

/** Color the temperature curve at the exact zero crossing, including curved segments. */
const minimumTemperatureLineColor = ({ chart }) => {
    const { ctx, chartArea, scales } = chart;
    if (!chartArea) return MINIMUM_TEMPERATURE_LIGHT_BLUE;
    const { top, bottom } = chartArea;
    const zeroY = scales.y.getPixelForValue(0);
    if (zeroY >= bottom) return MINIMUM_TEMPERATURE_LIGHT_BLUE;
    if (zeroY <= top) return 'blue';
    const gradient = ctx.createLinearGradient(0, top, 0, bottom);
    const crossing = (zeroY - top) / (bottom - top);
    gradient.addColorStop(0, MINIMUM_TEMPERATURE_LIGHT_BLUE);
    gradient.addColorStop(crossing, MINIMUM_TEMPERATURE_LIGHT_BLUE);
    gradient.addColorStop(crossing, 'blue');
    gradient.addColorStop(1, 'blue');
    return gradient;
};

const COLOR_MAP = {
    blue: [0, 0, 255],
    red: [255, 0, 0],
    green: [0, 128, 0],
    grey: [150, 150, 150],
    "#ddaa00": [221, 170, 0]
};

const clamp = (value, min, max) => Math.min(max, Math.max(min, value));

const TURBO_MIN = 0.05;
const TURBO_MAX = 0.95;

const turboColor = (t) => {
    const tt = clamp(t, TURBO_MIN, TURBO_MAX);
    const r = 34.61 + tt * (1172.33 + tt * (-10793.56 + tt * (33300.12 + tt * (-38394.49 + tt * 14825.05))));
    const g = 23.31 + tt * (557.33 + tt * (1225.33 + tt * (-3574.96 + tt * (1073.77 + tt * 707.56))));
    const b = 27.2 + tt * (3211.1 + tt * (-15327.97 + tt * (27814.0 + tt * (-22569.18 + tt * 6838.66))));
    return `rgb(${clamp(Math.round(r), 0, 255)}, ${clamp(Math.round(g), 0, 255)}, ${clamp(Math.round(b), 0, 255)})`;
};

const LIGHTEN_FACTOR = 0.65;

const getCanvasWidth = (canvas) => {
    if (!canvas) {
        return 0;
    }
    return canvas.clientWidth || canvas.width || 0;
};

const getFontFamily = () => {
    return Chart?.defaults?.font?.family || "sans-serif";
};

const estimateLabelWidth = (labels, fontSize, fontFamily, canvas) => {
    const ctx = canvas ? canvas.getContext("2d") : null;
    if (!ctx || typeof ctx.measureText !== "function") {
        return fontSize * 2;
    }
    const longestLabel = labels.reduce((longest, label) => {
        if (typeof label !== "string") {
            return longest;
        }
        return label.length > longest.length ? label : longest;
    }, "");
    const sample = longestLabel || "88.88";
    ctx.font = `${fontSize}px ${fontFamily}`;
    const metrics = ctx.measureText(sample);
    return metrics.width || fontSize * 2;
};

const computeTickStep = ({ labels, canvas, fontSize }) => {
    if (!Array.isArray(labels) || labels.length === 0) {
        return { step: 1, maxTicks: 2 };
    }
    const canvasWidth = getCanvasWidth(canvas);
    if (canvasWidth <= 0) {
        const maxTicks = Math.min(labels.length, 12);
        return { step: Math.max(1, Math.ceil(labels.length / maxTicks)), maxTicks };
    }
    const fontFamily = getFontFamily();
    const labelWidth = estimateLabelWidth(labels, fontSize, fontFamily, canvas);
    const padding = Math.ceil(labelWidth * 0.35);
    const approxTickWidth = Math.max(labelWidth + padding, Math.ceil(fontSize * 2.2));
    const maxTicks = Math.max(2, Math.floor(canvasWidth / approxTickWidth));
    const step = Math.max(1, Math.ceil(labels.length / maxTicks));
    return { step, maxTicks };
};

const buildXAxisTickOptions = (labels, fontSize, canvas, todayIndex = -1, predictionEnabled = false) => {
    const lastIndex = labels.length - 1;
    let cachedCanvasWidth = null;
    let cachedTickLayout = null;
    const resolveTickLayout = (scale) => {
        const activeCanvas = scale?.chart?.canvas || canvas;
        const canvasWidth = getCanvasWidth(activeCanvas);
        if (!cachedTickLayout || canvasWidth !== cachedCanvasWidth) {
            cachedCanvasWidth = canvasWidth;
            cachedTickLayout = computeTickStep({ labels, canvas: activeCanvas, fontSize });
        }
        return cachedTickLayout;
    };
    return {
        maxRotation: 0,
        minRotation: 0,
        autoSkip: false,
        align: 'inner',
        maxTicksLimit: resolveTickLayout(null).maxTicks,
        font: {
            size: fontSize
        },
        color: predictionEnabled ? (context) => Number(context.tick?.value ?? context.index) === todayIndex ? '#ff5555' : '#ffffff' : undefined,
        callback(value) {
            // Tick indices may change when Chart.js rebuilds or samples ticks.
            const index = Number(value);
            const { step } = resolveTickLayout(this);
            if (index === todayIndex) return labels[index];
            if (todayIndex >= 0 && Math.abs(index - todayIndex) < step) return '';
            const leavesRoomForLastLabel = lastIndex - index >= step;
            if (
                index === 0
                || index === lastIndex
                || (index % step === 0 && leavesRoomForLastLabel)
            ) {
                return labels[index] ?? value;
            }
            return "";
        }
    };
};

const gtsXAxis = (labels, fontSize, canvas, predictionEnabled, year) => {
    const today = new Date();
    const todayIndex = predictionEnabled && year === today.getFullYear()
        ? labels.indexOf(formatDayMonth(formatDateLocal(today))) : -1;
    return {
        min: 0,
        max: Math.max(0, labels.length - 1),
        backgroundColor: predictionEnabled ? '#242424' : undefined,
        grid: {
            color: (context) => todayIndex >= 0 && context.tick?.value === todayIndex
                ? '#ff0000' : context.tick?.label ? 'rgba(0, 0, 0, 0.1)' : 'transparent',
            lineWidth: (context) => todayIndex >= 0 && context.tick?.value === todayIndex ? 1.5 : 1
        },
        title: {
            display: true,
            text: t('Datum (Tag.Monat)'),
            color: predictionEnabled ? '#ffffff' : undefined
        },
        ticks: {
            ...buildXAxisTickOptions(labels, fontSize, canvas, todayIndex, predictionEnabled),
            maxTicksLimit: undefined
        }
    };
};

const gtsTooltipLabel = (context, predicted) => {
    const value = Number(context.parsed?.y ?? context.raw);
    const formatted = Number.isFinite(value)
        ? new Intl.NumberFormat(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(value)
        : context.formattedValue;
    return `${context.dataset.label}${predicted ? t(' (Prädiktion)') : ''}: ${formatted} °Cd`;
};

const parseColorToRgb = (color) => {
    if (color.startsWith("rgb(")) {
        const match = color.match(/rgb\((\d+),\s*(\d+),\s*(\d+)\)/);
        if (!match) {
            return null;
        }
        return [Number(match[1]), Number(match[2]), Number(match[3])];
    }
    if (color.startsWith("#") && color.length === 7) {
        return [
            parseInt(color.slice(1, 3), 16),
            parseInt(color.slice(3, 5), 16),
            parseInt(color.slice(5, 7), 16)
        ];
    }
    return COLOR_MAP[color] ?? null;
};

const lightenColor = (color, factor) => {
    const rgb = parseColorToRgb(color);
    if (!rgb) {
        return color;
    }
    const [r, g, b] = rgb;
    const lighten = (value) => Math.round(value + (255 - value) * factor);
    return `rgb(${lighten(r)}, ${lighten(g)}, ${lighten(b)})`;
};

const colorToRgba = (color, alpha) => {
    if (color.startsWith("rgb(")) {
        return color.replace("rgb(", "rgba(").replace(")", `, ${alpha})`);
    }
    if (color.startsWith("#") && color.length === 7) {
        const r = parseInt(color.slice(1, 3), 16);
        const g = parseInt(color.slice(3, 5), 16);
        const b = parseInt(color.slice(5, 7), 16);
        return `rgba(${r}, ${g}, ${b}, ${alpha})`;
    }
    const rgb = COLOR_MAP[color];
    if (!rgb) {
        return color;
    }
    return `rgba(${rgb[0]}, ${rgb[1]}, ${rgb[2]}, ${alpha})`;
};

const getTurboForIndex = (yearIndex, totalYears) => {
    const t = totalYears <= 1 ? TURBO_MIN : yearIndex / (totalYears - 1);
    return turboColor(t);
};

const getQueenForIndex = (yearIndex, year) => {
    const baseColor = beekeeperColor(year);
    if (yearIndex >= 5) {
        if (baseColor === "rgb(150, 150, 150)") {
            return "rgb(190, 190, 190)";
        }
        return lightenColor(baseColor, LIGHTEN_FACTOR);
    }
    return baseColor;
};

const getColorForIndex = (yearIndex, totalYears, year, scheme) => {
    if (scheme === "turbo") {
        return getTurboForIndex(yearIndex, totalYears);
    }
    return getQueenForIndex(yearIndex, year);
};

/**
 * Plot a single GTS dataset (the existing approach).
 * E.g. filteredResults => array of { date, gts }.
 */
export function plotData(results, yRange = null, colorScheme = "queen", predictionEnabled = false) {
    if (!results || results.length === 0) {
        console.warn("[charts.js] plotData() aufgerufen mit leeren Ergebnissen.");
        return null;
    }

    const POINTS_THRESHOLD = 100;
    const observedCount = results.filter(result => !result.predicted).length;
    const pointRadius = observedCount > POINTS_THRESHOLD ? 0 : 5;
    const pointHoverRadius = observedCount > POINTS_THRESHOLD ? 0 : 7;

    const labels = results.map(r => formatDayMonth(r.date));

    const data = results.map(r => r.gts);

    // Use the last date's year for color
    const endDate = parseDateStringLocal(results[results.length - 1].date);
    const yearColor = getColorForIndex(0, 1, endDate.getFullYear(), colorScheme);
    const isMobile = isMobileLayout();
    const isSmallMobile = isSmallMobileLayout();
    const axisFontSize = isSmallMobile ? 9 : (isMobile ? 10 : 12);
    const legendFontSize = isSmallMobile ? 9 : (isMobile ? 10 : 12);

    // Determine background color based on the year color
    const bgColor = colorToRgba(yearColor, 0.2);

    const canvas = document.getElementById('plot-canvas');
    const chartGTS = tagPlotType(createChart(canvas, {
        type: 'line',
        data: {
            labels: labels,
            datasets: [{
                label: String(endDate.getFullYear()),
                data: data,
                predictionStartDate: results.find(result => result.predicted)?.date,
                borderColor: yearColor,
                backgroundColor: bgColor,
                fill: true,
                tension: 0.1,
                pointRadius: (context) => results[context.dataIndex]?.predicted ? 0 : pointRadius,
                pointHoverRadius: pointHoverRadius,
                segment: {
                    borderDash: (context) => results[context.p1DataIndex]?.predicted ? [6, 4] : undefined
                }
            }]
        },
        options: {
            animation: false,
            responsive: true,
            maintainAspectRatio: false,
            scales: {
                y: {
                    beginAtZero: false,
                    min: yRange ? yRange.min : undefined,
                    max: yRange ? yRange.max : undefined,
                    title: {
                        display: true,
                        text: t('Grünland-Temperatur-Summe (°Cd)')
                    },
                    ticks: {
                        font: {
                            size: axisFontSize
                        }
                    }
                },
                x: gtsXAxis(labels, axisFontSize, canvas, predictionEnabled, endDate.getFullYear())
            },
            plugins: {
                tooltip: {
                    enabled: true,
                    mode: 'index',
                    intersect: false,
                    callbacks: {
                        label: (context) => gtsTooltipLabel(context, results[context.dataIndex]?.predicted)
                    },
                    itemSort: (a, b) => {
                        const aValue = Number(a.parsed?.y);
                        const bValue = Number(b.parsed?.y);
                        if (!Number.isFinite(aValue) || !Number.isFinite(bValue)) {
                            return 0;
                        }
                        return bValue - aValue;
                    }
                },
                legend: {
                    display: true,
                    position: isMobile ? 'bottom' : 'top',
                    labels: {
                        usePointStyle: true,
                        pointStyle: 'line',
                        font: {
                            size: legendFontSize
                        }
                    }
                }
            },
            interaction: {
                mode: 'nearest',
                intersect: false
            }
        }
    }), "GTS", results.map((result) => result.date));

    return chartGTS;
}

/**
 * Plot daily temps.
 */
export function plotDailyTemps(dates, temps, yRange = null, minimumTemps = null) {
    const labels = dates.map(dStr => formatDayMonth(dStr));

    let yearLabel = '';
    if (dates.length > 0) {
        const lastDate = parseDateStringLocal(dates[dates.length - 1]);
        yearLabel = String(lastDate.getFullYear());
    }
    const isMobile = isMobileLayout();
    const isSmallMobile = isSmallMobileLayout();
    const axisFontSize = isSmallMobile ? 9 : (isMobile ? 10 : 12);
    const legendFontSize = isSmallMobile ? 9 : (isMobile ? 10 : 12);

    const canvas = document.getElementById('temp-plot');
    const xTickOptions = buildXAxisTickOptions(labels, axisFontSize, canvas);
    const chartTemp = tagPlotType(createChart(canvas, {
        type: 'line',
        data: {
            labels: labels,
            datasets: [{
                label: `${t("Tagesmitteltemperatur")} ${yearLabel}`,
                data: temps,
                borderColor: 'rgba(20, 60, 60)',
                backgroundColor: 'rgba(20, 60, 60, 0.2)',
                fill: true,
                tension: 0.1,
                pointRadius: 5,
                pointHoverRadius: 7
            }, ...(minimumTemps ? [{
                label: `${t("Tagesminimaltemperatur")} ${yearLabel}`,
                data: minimumTemps,
                borderColor: 'blue',
                backgroundColor: 'rgba(0, 0, 255, 0.2)',
                pointBackgroundColor: (context) => context.raw < 0 ? 'blue' : 'rgba(0, 0, 255, 0.2)',
                pointBorderColor: (context) => context.raw < 0 ? 'blue' : MINIMUM_TEMPERATURE_LIGHT_BLUE,
                segment: { borderColor: minimumTemperatureLineColor },
                fill: false,
                tension: 0.1,
                pointRadius: 5,
                pointHoverRadius: 7
            }] : [])]
        },
        options: {
            animation: false,
            responsive: true,
            maintainAspectRatio: false,
            scales: {
                y: {
                    beginAtZero: false,
                    min: yRange ? yRange.min : undefined,
                    max: yRange ? yRange.max : undefined,
                    title: {
                        display: true,
                        text: minimumTemps ? t('Temperatur (°C)') : t('Tagesmitteltemperatur (°C)')
                    },
                    ticks: {
                        font: {
                            size: axisFontSize
                        }
                    }
                },
                x: {
                    title: {
                        display: true,
                        text: t('Datum (Tag.Monat)')
                    },
                    ticks: xTickOptions
                }
            },
            plugins: {
                tooltip: {
                    enabled: true,
                    mode: 'index',
                    intersect: false,
                    itemSort: (a, b) => {
                        const aValue = Number(a.parsed?.y);
                        const bValue = Number(b.parsed?.y);
                        if (!Number.isFinite(aValue) || !Number.isFinite(bValue)) {
                            return 0;
                        }
                        return bValue - aValue;
                    }
                },
                legend: {
                    display: true,
                    position: isMobile ? 'bottom' : 'top',
                    labels: {
                        font: {
                            size: legendFontSize
                        }
                    }
                }
            },
            interaction: {
                mode: 'nearest',
                intersect: false
            }
        }
    }), "temperature", dates);

    return chartTemp;
}

/**
 * Plot multiple lines (one per year) in a single GTS chart
 * e.g. multiYearData => [
 *    { year: 2024, labels: [...], gtsValues: [...] },
 *    { year: 2023, labels: [...], gtsValues: [...] },
 *    ...
 * ]
 */
export function plotMultipleYearData(multiYearData, yRange = null, colorScheme = "queen", predictionEnabled = false) {
    const canvas = document.getElementById('plot-canvas');

    const years = multiYearData.map(item => item.year);
    const newestYear = Math.max(...years);
    const newestYearData = multiYearData.find(item => item.year === newestYear);
    const masterLabels = newestYearData?.labels || [];
    const observedCount = newestYearData?.predictionStartIndex ?? masterLabels.length;
    const isMobile = isMobileLayout();
    const isSmallMobile = isSmallMobileLayout();
    const axisFontSize = isSmallMobile ? 9 : (isMobile ? 10 : 12);
    const legendFontSize = isSmallMobile ? 9 : (isMobile ? 10 : 12);
    const POINTS_THRESHOLD = 100;
    const scheme = colorScheme;
    const getLastFiniteValue = (values) => {
        for (let i = values.length - 1; i >= 0; i--) {
            const value = Number(values[i]);
            if (Number.isFinite(value)) {
                return value;
            }
        }
        return null;
    };

    const getPointRadius = (length) => (length > POINTS_THRESHOLD ? 0 : 4);
    const getPointHoverRadius = (length) => (length > POINTS_THRESHOLD ? 0 : 6);

    // Build multiple Chart.js datasets
    let temperatureColors = null;
    let temperatureValues = null;
    if (scheme === "temperature") {
        temperatureValues = new Map();
        multiYearData.forEach((item) => {
            const lastValue = getLastFiniteValue(item.gtsValues);
            if (lastValue !== null) {
                temperatureValues.set(item.year, lastValue);
            }
        });
        const sortedByGts = [...multiYearData].sort((a, b) => {
            const aLast = temperatureValues.get(a.year) ?? 0;
            const bLast = temperatureValues.get(b.year) ?? 0;
            return aLast - bLast;
        });
        temperatureColors = new Map();
        const total = sortedByGts.length;
        sortedByGts.forEach((item, index) => {
            temperatureColors.set(item.year, getTurboForIndex(index, total));
        });
    }

    const datasets = multiYearData.map(item => {
        const yearIndex = newestYear - item.year;
        const borderColor = scheme === "temperature"
            ? temperatureColors.get(item.year)
            : getColorForIndex(yearIndex, multiYearData.length, item.year, scheme);
        const isOlder = yearIndex >= 5;
        const pointRadius = getPointRadius(observedCount);
        const pointHoverRadius = getPointHoverRadius(observedCount);
        const bgColor = colorToRgba(borderColor, 0.0);
        const valuesByDate = new Map(item.labels.map((label, index) => [label, item.gtsValues[index]]));

        return {
            label: `${item.year}`,
            data: masterLabels.map(label => valuesByDate.get(label) ?? null),
            spanGaps: true,
            predictionStartDate: Number.isInteger(item.predictionStartIndex)
                ? buildExportDatesForYear(item.labels, item.year)[item.predictionStartIndex] : undefined,
            borderColor: borderColor,
            backgroundColor: bgColor,
            fill: true,
            tension: 0.1,
            pointRadius: (context) => Number.isInteger(item.predictionStartIndex)
                && context.dataIndex >= item.predictionStartIndex ? 0 : pointRadius,
            pointHoverRadius: pointHoverRadius,
            pointStyle: isOlder ? 'triangle' : 'circle',
            segment: {
                borderDash: (context) => Number.isInteger(item.predictionStartIndex)
                    && context.p1DataIndex >= item.predictionStartIndex ? [6, 4] : undefined
            }
        };
    });

    // console.log("[charts.js] plotMultipleYearData() masterLabels = ", masterLabels);

    const chartGTS = tagPlotType(createChart(canvas, {
        type: 'line',
        data: {
            labels: masterLabels,
            datasets: datasets
        },
        options: {
            animation: false,
            responsive: true,
            maintainAspectRatio: false,
            scales: {
                x: gtsXAxis(masterLabels, axisFontSize, canvas, predictionEnabled, newestYear),
                y: {
                    beginAtZero: false,
                    min: yRange ? yRange.min : undefined,
                    max: yRange ? yRange.max : undefined,
                    title: {
                        display: true,
                        text: t('Grünland-Temperatur-Summe (°Cd)')
                    },
                    ticks: {
                        font: {
                            size: axisFontSize
                        }
                    }
                }
            },
            plugins: {
                tooltip: {
                    enabled: true,
                    mode: 'index',
                    intersect: false,
                    itemSort: (a, b) => {
                        const aValue = Number(a.parsed?.y);
                        const bValue = Number(b.parsed?.y);
                        if (!Number.isFinite(aValue) || !Number.isFinite(bValue)) {
                            return 0;
                        }
                        return bValue - aValue;
                    },
                    callbacks: {
                        label: (context) => {
                            const entry = multiYearData[context.datasetIndex];
                            const predicted = Number.isInteger(entry?.predictionStartIndex)
                                && context.dataIndex >= entry.predictionStartIndex;
                            return gtsTooltipLabel(context, predicted);
                        }
                    }
                },
                legend: {
                    display: true,
                    position: isMobile ? 'bottom' : 'top',
                    labels: scheme === "temperature"
                        ? {
                            generateLabels: (chart) => {
                                const defaultGenerator = Chart?.defaults?.plugins?.legend?.labels?.generateLabels;
                                const labels = typeof defaultGenerator === "function"
                                    ? defaultGenerator(chart)
                                    : chart.data.datasets.map((dataset, datasetIndex) => ({
                                        text: dataset.label,
                                        fillStyle: dataset.borderColor,
                                        strokeStyle: dataset.borderColor,
                                        hidden: !chart.isDatasetVisible(datasetIndex),
                                        datasetIndex
                                    }));

                                return labels.sort((a, b) => {
                                    const aYear = Number(chart.data.datasets[a.datasetIndex].label);
                                    const bYear = Number(chart.data.datasets[b.datasetIndex].label);
                                    const aValue = temperatureValues?.get(aYear);
                                    const bValue = temperatureValues?.get(bYear);
                                    if (!Number.isFinite(aValue) || !Number.isFinite(bValue)) {
                                        return 0;
                                    }
                                    return bValue - aValue;
                                });
                            },
                            font: {
                                size: legendFontSize
                            }
                        }
                        : {
                            font: {
                                size: legendFontSize
                            }
                        }
                }
            },
            interaction: {
                mode: 'nearest',
                intersect: false
            }
        }
    }), "GTS", buildExportDatesForYear(masterLabels, newestYear));

    return chartGTS;
}

const COMPARISON_COLORS = ["red", "green", "blue", "magenta", "cyan", "orange"];

export function plotComparisonData(labels, series, yRange = null, exportDates = []) {
    if (!Array.isArray(labels) || labels.length === 0) {
        console.warn("[charts.js] plotComparisonData() called with empty labels.");
        return null;
    }
    if (!Array.isArray(series) || series.length === 0) {
        console.warn("[charts.js] plotComparisonData() called with empty series.");
        return null;
    }

    const canvas = document.getElementById('plot-canvas');
    const isMobile = isMobileLayout();
    const isSmallMobile = isSmallMobileLayout();
    const axisFontSize = isSmallMobile ? 9 : (isMobile ? 10 : 12);
    const legendFontSize = isSmallMobile ? 9 : (isMobile ? 10 : 12);
    const xTickOptions = buildXAxisTickOptions(labels, axisFontSize, canvas);
    const POINTS_THRESHOLD = 100;
    const getPointRadius = (length) => (length > POINTS_THRESHOLD ? 0 : 4);
    const getPointHoverRadius = (length) => (length > POINTS_THRESHOLD ? 0 : 6);

    const datasets = series.map((entry) => {
        const color = entry.color || COMPARISON_COLORS[0];
        return {
            label: entry.label,
            data: entry.values,
            borderColor: color,
            backgroundColor: "transparent",
            fill: false,
            tension: 0.1,
            pointRadius: getPointRadius(entry.values.length),
            pointHoverRadius: getPointHoverRadius(entry.values.length)
        };
    });

    return tagPlotType(createChart(canvas, {
        type: 'line',
        data: {
            labels: labels,
            datasets: datasets
        },
        options: {
            animation: false,
            responsive: true,
            maintainAspectRatio: false,
            scales: {
                y: {
                    beginAtZero: false,
                    min: yRange ? yRange.min : undefined,
                    max: yRange ? yRange.max : undefined,
                    title: {
                        display: true,
                        text: t('Grünland-Temperatur-Summe (°Cd)')
                    },
                    ticks: {
                        font: {
                            size: axisFontSize
                        }
                    }
                },
                x: {
                    title: {
                        display: true,
                        text: t('Datum (Tag.Monat)')
                    },
                    ticks: xTickOptions
                }
            },
            plugins: {
                tooltip: {
                    enabled: true,
                    mode: 'index',
                    intersect: false,
                    itemSort: (a, b) => {
                        const aValue = Number(a.parsed?.y);
                        const bValue = Number(b.parsed?.y);
                        if (!Number.isFinite(aValue) || !Number.isFinite(bValue)) {
                            return 0;
                        }
                        return bValue - aValue;
                    },
                    callbacks: {}
                },
                legend: {
                    display: true,
                    position: isMobile ? 'bottom' : 'top',
                    labels: {
                        font: {
                            size: legendFontSize
                        }
                    }
                }
            },
            interaction: {
                mode: 'nearest',
                intersect: false
            }
        }
    }), "comparison", exportDates);
}
