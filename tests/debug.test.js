import { readFileSync } from 'node:fs';

beforeEach(() => {
  jest.resetModules();
  localStorage.clear();
  loadSettings();
});
function loadSettings() {
  document.body.innerHTML = new DOMParser().parseFromString(
    readFileSync('components/einstellungen.html', 'utf8'), 'text/html'
  ).body.innerHTML;
}
afterEach(() => jest.restoreAllMocks());

test('debug is opt-in and survives navigation, stopping preserves a downloadable log', async () => {
  await import('../assets/js/settings');
  const { debugEvent, debugEnabled, readDebugLog } = await import('../assets/js/debug');
  const toggle = document.querySelector('#sonstiges-content #debug-enabled');
  expect(toggle.checked).toBe(false);
  debugEvent('plot.start', { site: 'loc-1' });
  expect(readDebugLog()).toEqual([]);
  toggle.click();
  expect(debugEnabled()).toBe(true);
  debugEvent('plot.start', { site: 'loc-1' });
  loadSettings();
  jest.resetModules();
  await import('../assets/js/settings');
  const restored = document.querySelector('#debug-enabled');
  expect(restored.checked).toBe(true);
  restored.click();
  expect(debugEnabled()).toBe(false);
  const saved = readDebugLog();
  expect(saved).toContainEqual(expect.objectContaining({ event: 'plot.start', site: 'loc-1' }));
  debugEvent('plot.start', { site: 'loc-2' });
  expect(readDebugLog()).toEqual(saved);
  URL.createObjectURL = jest.fn(() => 'blob:test');
  URL.revokeObjectURL = jest.fn();
  const click = jest.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
  document.querySelector('#debug-download').click();
  expect(click).toHaveBeenCalled();
  expect(URL.createObjectURL.mock.calls[0][0].type).toBe('application/json');
  document.querySelector('#debug-clear').click();
  expect(readDebugLog()).toEqual([]);
  expect(document.querySelector('#debug-download').disabled).toBe(true);
});

test('records grid identity, cache origin, HTTP failure and replayable inputs without coordinates or names', async () => {
  const { setDebugEnabled, readDebugLog, debugGts } = await import('../assets/js/debug');
  const { fetchHistoricalData } = await import('../assets/js/dataService');
  const { createWeatherCacheStore } = await import('../assets/js/locationStore');
  const cache = createWeatherCacheStore('loc-1');
  setDebugEnabled(true);
  const day = new Date(2023, 0, 1);
  global.fetch = jest.fn().mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({
    latitude: 51.12345, longitude: 1.23456, elevation: 350,
    daily: { time: ['2023-01-01'], temperature_2m_mean: [7] }
  }) }).mockResolvedValueOnce({ ok: false, status: 429, statusText: 'private value' });
  for (let i = 0; i < 2; i++) await fetchHistoricalData(51.12349, 1.23459, day, day, cache);
  await expect(fetchHistoricalData(51.12348, 1.23459, day, day, cache)).rejects.toThrow();
  debugGts('loc-1', ['2023-01-01'], [7], [{ date: '2023-01-01', gts: 3.5 }]);
  const records = readDebugLog();
  const weather = records.filter(record => record.event === 'weather.result');
  expect(weather.map(item => item.cached)).toEqual([false, true]);
  expect(weather[0]).toMatchObject({ site: 'loc-1', elevation: 350, decimals: 5, grid: 1 });
  expect(weather[1].grid).toBe(weather[0].grid);
  expect(records).toContainEqual(expect.objectContaining({ event: 'weather.error', status: 429 }));
  expect(records.at(-1)).toMatchObject({ event: 'gts.result', start: '2023-01-01', temperatures: [7], total: 3.5 });
  expect(JSON.stringify(records)).not.toMatch(/51\.1234|1\.2345|private value|https:|latitude|longitude/);
});

test('bounds log size, tolerates invalid storage and cannot break work on quota failure', async () => {
  const { debugEvent, setDebugEnabled, readDebugLog } = await import('../assets/js/debug');
  localStorage.setItem('beelotDebugLog', '{');
  setDebugEnabled(true);
  for (let i = 0; i < 270; i++) debugEvent('plot.start', { count: i });
  expect(readDebugLog().length).toBeLessThanOrEqual(256);
  expect(readDebugLog().at(-1).count).toBe(269);
  jest.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('quota'); });
  expect(() => debugEvent('plot.start')).not.toThrow();
});
