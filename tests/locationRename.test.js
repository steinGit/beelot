import { readFileSync } from 'node:fs';

const select = selector => document.querySelector(selector);
const edit = value => {
  select('.location-tab.active .location-name').dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
  const input = select('.location-name-input');
  input.value = value;
  return input;
};

afterEach(() => jest.restoreAllMocks());

test.each(['de', 'en'])('immediately updates only the renamed site in every comparison (%s)', async language => {
  jest.resetModules();
  localStorage.clear();
  localStorage.setItem('beelotLanguage', language);
  const page = new DOMParser().parseFromString(readFileSync('index.html', 'utf8'), 'text/html');
  document.body.innerHTML = page.body.innerHTML;
  const store = await import('../assets/js/locationStore.js');
  const { PlotUpdater } = await import('../assets/js/plotUpdater.js');
  const run = jest.spyOn(PlotUpdater.prototype, 'run').mockResolvedValue(undefined);
  const sites = [store.getActiveLocation(), store.createLocationEntry(), store.createLocationEntry(),
    store.createLocationEntry()];
  const names = ['Hedge West', 'Hedge', 'East', 'Hedge'];
  sites.forEach((site, index) => store.renameLocation(site.id, names[index]));
  await import('../assets/js/main.js');
  document.dispatchEvent(new Event('DOMContentLoaded'));
  const updater = run.mock.instances[0];
  updater.request = { timeframe: 'ytd', yearRange: 1, canDisplay: () => true };
  const date = '2026-03-30';
  sites.forEach((site, index) => store.updateLocation(site.id, current => {
    current.ui.selectedDate = date;
    current.calculations.gtsResults = [
      { date: '2026-03-27', gts: [80, 120, 110, 105][index] },
      { date, gts: [100, 140, 120, 120][index] }
    ];
  }));
  const end = new Date(2026, 2, 30);
  updater.step12UpdateErgebnisText([{ date, gts: 120 }], end);
  jest.spyOn(updater, 'getCachedMultiYearData').mockReturnValue([]);
  await updater.step14bUpdateGtsComparison();
  const result = select('#gts-year-comparison');
  const original = result.textContent;
  expect(original).toContain('Hedge West');
  const calls = run.mock.calls.length;
  edit('  Hedge_test  ').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  expect(select('.location-tab.active .location-name').textContent).toBe('Hedge_test');
  expect(select('#legend-location-label').textContent).toBe('Hedge_test:');
  expect(result.textContent.match(/Hedge_test/g)).toHaveLength(3);
  expect(result.textContent).toContain('Hedge West');
  expect(result.textContent.replaceAll('Hedge_test', 'Hedge')).toBe(original);
  expect(store.getActiveLocation().name).toBe('Hedge_test');

  edit('<b>East</b>').blur();
  expect(result.textContent.match(/<b>East<\/b>/g)).toHaveLength(3);
  expect(result.querySelector('b')).toBeNull();
  const saved = result.textContent;
  edit('Cancelled').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  expect(result.textContent).toBe(saved);
  expect(store.getActiveLocation().name).toBe('<b>East</b>');
  expect(run).toHaveBeenCalledTimes(calls);
});
