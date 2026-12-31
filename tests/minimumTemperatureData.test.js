import { fetchHistoricalData, fetchRecentData } from '../assets/js/dataService.js';
import { fetchMergedWeatherData } from '../assets/js/weatherData.js';
import { formatDateLocal } from '../assets/js/utils.js';

function responseFor(url, temperature) {
    const parameters = new URL(url).searchParams;
    const variable = parameters.get('daily');
    const [year, month, day] = parameters.get('start_date').split('-').map(Number);
    const dates = [];
    const date = new Date(year, month - 1, day);
    while (formatDateLocal(date) <= parameters.get('end_date')) {
        dates.push(formatDateLocal(date));
        date.setDate(date.getDate() + 1);
    }
    return {
        ok: true,
        json: async () => ({ daily: {
            time: dates, [variable]: dates.map(value => temperature(value, variable))
        } })
    };
}

beforeEach(() => {
    localStorage.clear();
    jest.useFakeTimers().setSystemTime(new Date(2026, 10, 22, 12));
});
afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
});

test('keeps cached means and minima separate and reuses complete historical minimum years', async () => {
    global.fetch = jest.fn(async url => responseFor(url, (_date, variable) => (
        variable === 'temperature_2m_min' ? -2 : 8
    )));
    const start = new Date(2025, 10, 1), end = new Date(2025, 10, 3);
    const mean = await fetchHistoricalData(48, 9, start, end);
    const minimum = await fetchHistoricalData(48, 9, start, end, null, false, 'temperature_2m_min');
    expect(minimum.daily.temperature_2m_min).toEqual([-2, -2, -2]);
    expect(mean.daily.temperature_2m_mean).toEqual([8, 8, 8]);
    expect(global.fetch).toHaveBeenCalledTimes(2);
    await fetchHistoricalData(48, 9, start, new Date(2025, 10, 4), null, false, 'temperature_2m_min');
    expect(global.fetch).toHaveBeenCalledTimes(2);
    const urls = global.fetch.mock.calls.map(([url]) => new URL(url));
    expect(urls[1].searchParams.get('daily')).toBe('temperature_2m_min');
    expect(urls[1].searchParams.get('start_date')).toBe('2025-01-01');
    expect(urls[1].searchParams.get('end_date')).toBe('2025-12-31');
});

test('repairs recent missing minima, preserves valid zeroes, and reuses the owning location cache', async () => {
    const entries = new Map();
    const cache = { get: key => entries.get(key), set: (key, value) => entries.set(key, value), remove: key => entries.delete(key) };
    global.fetch = jest.fn(async url => responseFor(url, date => {
        if (new URL(url).hostname.startsWith('archive-')) {
            return date >= '2026-11-20' ? null : 0;
        }
        return -2;
    }));
    const args = [48, 9, new Date(2026, 10, 1), new Date(2026, 10, 21),
        new Date(2026, 10, 12), cache, new Date(2026, 10, 22), 'temperature_2m_min'];
    const weather = await fetchMergedWeatherData(...args);
    expect(weather.allTemps).toEqual([...Array(19).fill(0), -2, -2]);
    expect(global.fetch).toHaveBeenCalledTimes(2);
    const recentUrl = new URL(global.fetch.mock.calls[1][0]);
    expect(recentUrl.searchParams.get('daily')).toBe('temperature_2m_min');
    expect(recentUrl.searchParams.get('start_date')).toBe('2026-11-20');
    expect(recentUrl.searchParams.get('end_date')).toBe('2026-11-21');
    expect(await fetchMergedWeatherData(...args)).toEqual(weather);
    expect(global.fetch).toHaveBeenCalledTimes(2);
    expect([...entries.keys()].every(key => key.includes('_min_'))).toBe(true);
    expect(localStorage.length).toBe(0);
});

test('rejects a mean-only response to a minimum-temperature request', async () => {
    global.fetch = jest.fn().mockResolvedValue({ ok: true, json: async () => ({
        daily: { time: ['2026-11-01'], temperature_2m_mean: [-5] }
    }) });
    await expect(fetchHistoricalData(48, 9, new Date(2026, 10, 1), new Date(2026, 10, 1), null, false, 'temperature_2m_min'))
        .rejects.toMatchObject({ name: 'OpenMeteoError' });
});

test('rejects unsupported daily variables before requesting data', async () => {
    global.fetch = jest.fn();
    await expect(fetchRecentData(48, 9, new Date(2026, 10, 1), new Date(2026, 10, 1), null, '__proto__'))
        .rejects.toThrow('Unsupported temperature variable');
    expect(global.fetch).not.toHaveBeenCalled();
});

test.each([
    ['past year', fetchHistoricalData, 2025],
    ['current year', fetchHistoricalData, 2026],
    ['recent', fetchRecentData, 2026]
])('keeps nearby points distinct in the %s request and cache', async (_, request, year) => {
    const day = new Date(year, 0, 1);
    global.fetch = jest.fn(async url => responseFor(url, () => Number(new URL(url).searchParams.get('latitude'))));
    localStorage.setItem('historical_50_-1_2025', JSON.stringify({
        daily: { time: ['2025-01-01'], temperature_2m_mean: [0] }
    }));
    for (const lat of [50.00123, 50.00125, 50.00123]) {
        const response = await request(lat, -1.003457, day, day);
        expect(response.daily.temperature_2m_mean).toEqual([lat]);
    }
    expect(global.fetch).toHaveBeenCalledTimes(2);
    expect(new URL(global.fetch.mock.calls[0][0]).searchParams.get('longitude')).toBe('-1.00346');
});

describe('current-year replay', () => {
    const start = new Date(2026, 0, 1);
    const replay = (end, cache = null, variable = 'temperature_2m_mean') =>
        fetchMergedWeatherData(48, 9, start, end, start, cache, new Date(), variable);

    test('plays March to October from one archive download and never leaks later values', async () => {
        global.fetch = jest.fn(async url => responseFor(url, date => date === '2026-03-15' ? 0 : 7));
        const first = await replay(new Date(2026, 2, 15));
        expect(first.allDates.at(-1)).toBe('2026-03-15');
        expect(first.allTemps.at(-1)).toBe(0);
        global.fetch.mockRejectedValue(new Error('offline'));
        for (const day of [new Date(2026, 2, 16), new Date(2026, 9, 19), new Date(2026, 2, 14)]) {
            const result = await replay(day);
            expect(result.allDates.at(-1)).toBe(formatDateLocal(day));
            expect(result.provisional).toBe(false);
        }
        expect(global.fetch).toHaveBeenCalledTimes(1);
        expect(localStorage.length).toBe(1);
    });

    test('shares simultaneous downloads by variable, while caching each location independently', async () => {
        global.fetch = jest.fn(async url => responseFor(url, (_, field) => field.endsWith('min') ? -2 : 8));
        const { createWeatherCacheStore, createLocationEntry } = await import('../assets/js/locationStore.js');
        const a = createLocationEntry().id;
        const b = createLocationEntry().id;
        const results = await Promise.all([a, b, a, b].map((id, i) =>
            replay(new Date(2026, 2, 15 + i), createWeatherCacheStore(id))));
        expect(results.map(r => r.allDates.length)).toEqual([74, 75, 76, 77]);
        expect(global.fetch).toHaveBeenCalledTimes(1);
        for (const id of [a, b]) await replay(new Date(2026, 9, 19), createWeatherCacheStore(id));
        expect(global.fetch).toHaveBeenCalledTimes(1);
        expect((await replay(new Date(2026, 9, 19), createWeatherCacheStore(a), 'temperature_2m_min')).allTemps.at(-1)).toBe(-2);
        expect(global.fetch).toHaveBeenCalledTimes(2);
    });

    test('reuses a longer cached range from an earlier version without mixing points or minima', async () => {
        const { createWeatherCacheStore, createLocationEntry } = await import('../assets/js/locationStore.js');
        const cache = createWeatherCacheStore(createLocationEntry().id);
        global.fetch = jest.fn(async url => responseFor(url, () => 6));
        for (const month of [3, 5, 9]) {
            await fetchHistoricalData(48, 9, start, new Date(2026, month, 20), cache);
        }
        await fetchHistoricalData(49, 9, start, new Date(2026, 9, 20), cache);
        global.fetch.mockRejectedValue(new Error('offline'));
        const weather = await replay(new Date(2026, 9, 19), cache);
        expect(weather.allTemps).toEqual(Array(292).fill(6));
        expect(global.fetch).toHaveBeenCalledTimes(4);
        expect(cache.keys()).toHaveLength(2);
        await expect(replay(new Date(2026, 9, 21), cache)).rejects.toMatchObject({ name: 'OpenMeteoError' });
        await expect(replay(new Date(2026, 9, 19), cache, 'temperature_2m_min')).rejects.toMatchObject({ name: 'OpenMeteoError' });
    });

    test('retries failed downloads and refreshes the archive when its six-hour lifetime expires', async () => {
        global.fetch = jest.fn(async url => responseFor(url, () => 10)).mockResolvedValueOnce({ ok: false, status: 429 });
        await expect(replay(new Date(2026, 2, 15))).rejects.toMatchObject({ name: 'OpenMeteoError' });
        await replay(new Date(2026, 2, 15));
        jest.advanceTimersByTime(6 * 3600000);
        await replay(new Date(2026, 2, 15));
        expect(global.fetch).toHaveBeenCalledTimes(3);
    });
});

describe('archive and forecast date boundaries', () => {
    const start = new Date(2026, 0, 1);
    const end = new Date(2026, 11, 31);
    const recent = new Date(2026, 11, 1);
    const ranges = () => global.fetch.mock.calls.map(([url]) => {
        const { pathname, searchParams } = new URL(url);
        return [pathname, searchParams.get('start_date'), searchParams.get('end_date')];
    });

    function simulateArchive(limit) {
        global.fetch = jest.fn(async url => {
            const { pathname, searchParams } = new URL(url);
            if (pathname === '/v1/era5' && searchParams.get('end_date') > limit) {
                return {
                    ok: false, status: 400,
                    json: async () => ({ reason: "Parameter 'end_date' is out of allowed range from 1940-01-01 to " + limit })
                };
            }
            if (pathname === '/v1/forecast' && searchParams.get('start_date') < '2026-10-01') {
                return { ok: false, status: 400 };
            }
            return responseFor(url, () => pathname === '/v1/era5' ? 5 : 4.7);
        });
    }

    test.each(['temperature_2m_mean', 'temperature_2m_min'])('uses the UTC archive day before UTC midnight for %s', async variable => {
        // Berlin is already on December 31. Request dates are local calendar dates.
        const now = new Date('2026-12-30T23:15:00Z');
        jest.setSystemTime(now);
        simulateArchive('2026-12-30');
        const args = [48, 9, start, end, recent, null, now, variable];
        const weather = await fetchMergedWeatherData(...args);
        expect(weather.allDates).toHaveLength(365);
        expect(weather.allTemps).toEqual([...Array(364).fill(5), 4.7]);
        expect(await fetchMergedWeatherData(...args)).toEqual(weather);
        expect(ranges()).toEqual([
            ['/v1/era5', '2026-01-01', '2026-12-30'],
            ['/v1/forecast', '2026-12-31', '2026-12-31']
        ]);
        expect(global.fetch.mock.calls.every(([url]) => new URL(url).searchParams.get('daily') === variable)).toBe(true);
        jest.setSystemTime(new Date('2026-12-31T12:00:00Z'));
        simulateArchive('2026-12-31');
        const updated = await fetchMergedWeatherData(48, 9, start, end, recent, null, new Date(), variable);
        expect(updated.allTemps.at(-1)).toBe(5);
        expect(updated.provisional).toBe(false);
        expect(ranges()).toEqual([['/v1/era5', '2026-01-01', '2026-12-31']]);
    });

    test('respects an earlier end date returned by the archive and keeps the accepted days', async () => {
        jest.setSystemTime(new Date('2026-12-31T12:00:00Z'));
        simulateArchive('2026-12-29');
        const weather = await fetchMergedWeatherData(48, 9, start, end, recent);
        expect(weather.allTemps).toEqual([...Array(363).fill(5), 4.7, 4.7]);
        expect(ranges()).toEqual([
            ['/v1/era5', '2026-01-01', '2026-12-31'],
            ['/v1/era5', '2026-01-01', '2026-12-29'],
            ['/v1/forecast', '2026-12-30', '2026-12-31']
        ]);
    });

    test('on January 1 before UTC midnight only the new day is needed', async () => {
        jest.setSystemTime(new Date('2026-12-31T23:15:00Z'));
        simulateArchive('2026-12-31');
        const first = new Date(2027, 0, 1);
        const weather = await fetchMergedWeatherData(48, 9, first, first, first);
        expect(weather.allDates).toEqual(['2027-01-01']);
        expect(weather.allTemps).toEqual([4.7]);
        expect(ranges()).toEqual([['/v1/forecast', '2027-01-01', '2027-01-01']]);
    });

    test('a genuine archive failure never requests a full year from the forecast API', async () => {
        jest.setSystemTime(new Date('2026-12-31T12:00:00Z'));
        global.fetch = jest.fn().mockResolvedValue({ ok: false, status: 503 });
        await expect(fetchMergedWeatherData(48, 9, start, end, recent)).rejects.toMatchObject({ name: 'OpenMeteoError' });
        expect(ranges()).toEqual([['/v1/era5', '2026-01-01', '2026-12-31']]);
    });
});
