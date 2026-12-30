import { execFileSync } from "node:child_process";
import process from "node:process";
import { PlotUpdater } from "../assets/js/plotUpdater.js";
import { getLocationsInOrder } from "../assets/js/locationStore.js";

function createUpdater() {
  document.body.innerHTML = `
    <p id="result"><span id="gts-year-comparison"></span></p>
    <select id="zeitraum"><option value="28">28 days</option></select>
    <input id="datum" value="2026-03-30">
    <section class="hinweis-section"></section>
    <div id="gts"></div><div id="temp"></div>`;
  const updater = new PlotUpdater({
    locationId: getLocationsInOrder()[0].id,
    datumInput: document.querySelector("#datum"),
    zeitraumSelect: document.querySelector("#zeitraum"),
    ergebnisTextEl: document.querySelector("#result"),
    hinweisSection: document.querySelector(".hinweis-section"),
    gtsPlotContainer: document.querySelector("#gts"),
    tempPlotContainer: document.querySelector("#temp")
  });
  updater.request = Object.freeze({
    timeframe: "28",
    yearRange: 1,
    canDisplay: () => true,
    canStore: () => true
  });
  updater.currentGtsValue = 100;
  updater.currentEndDate = new Date(2026, 2, 30);
  updater.currentPlotStartDate = new Date(2026, 2, 15);
  updater.latestFilteredResults = [{ date: "2026-03-30", gts: 100 }];
  updater.currentLat = 48;
  updater.currentLon = 9;
  return updater;
}

describe("GTS year comparison", () => {
  test("uses full-year data when the threshold was already reached before the display window", async () => {
    const updater = createUpdater();
    jest.spyOn(updater, "getCachedMultiYearData").mockReturnValue([
      { year: 2025, labels: ["15.3"], gtsValues: [150] }
    ]);
    const fullYear = jest.spyOn(updater, "getFullYearEntry").mockResolvedValue({
      year: 2025,
      labels: ["20.2", "21.2"],
      gtsValues: [100, 105]
    });

    await updater.step14bUpdateGtsComparison();

    expect(fullYear).toHaveBeenCalledWith(2025);
    expect(document.querySelector("#gts-year-comparison").textContent)
      .toContain("Gegenüber 2025 um 38 Tage langsamer");
  });

  test("keeps a crossing found inside the displayed window", async () => {
    const updater = createUpdater();
    jest.spyOn(updater, "getCachedMultiYearData").mockReturnValue([
      { year: 2025, labels: ["15.3", "16.3"], gtsValues: [90, 100] }
    ]);
    const fullYear = jest.spyOn(updater, "getFullYearEntry");

    await updater.step14bUpdateGtsComparison();

    expect(fullYear).not.toHaveBeenCalled();
    expect(document.querySelector("#gts-year-comparison").textContent)
      .toContain("Gegenüber 2025 um 14 Tage langsamer");
  });

  test("counts calendar days independently of daylight-saving changes", () => {
    const script = `
      globalThis.localStorage = {
        getItem: () => null,
        setItem: () => {},
        removeItem: () => {}
      };
      const { PlotUpdater } = await import('./assets/js/plotUpdater.js');
      console.log(PlotUpdater.prototype.getDayOfYear(new Date(2026, 2, 30)));
    `;
    const output = execFileSync(process.execPath, ["--input-type=module", "--eval", script], {
      cwd: process.cwd(),
      encoding: "utf8",
      env: { ...process.env, TZ: "America/Los_Angeles" }
    });

    expect(Number(output.trim())).toBe(89);
  });

  test("retains the additional leap-year day in day indices", () => {
    const updater = createUpdater();

    expect(updater.getDayOfYear(new Date(2024, 1, 29))).toBe(60);
    expect(updater.getDayOfYear(new Date(2024, 2, 1))).toBe(61);
    expect(updater.getDayOfYear(new Date(2025, 2, 1))).toBe(60);
  });
});

describe("location GTS comparison", () => {
  const end = "2026-03-30";
  let updater, first, second, store;

  function setCurve(site, name, values) {
    store.updateLocation(site.id, location => {
      location.name = name;
      location.ui.selectedDate = end;
      location.calculations.gtsResults = values.map(([date, gts]) => ({ date, gts }));
    });
  }

  async function compare(site) {
    updater.setLocationId(site.id);
    updater.currentGtsValue = store.getLocationById(site.id).calculations.gtsResults.at(-1).gts;
    await updater.step14bUpdateGtsComparison();
    const result = document.querySelector("#gts-year-comparison");
    result.querySelectorAll("br").forEach(br => br.replaceWith("\n"));
    return result.textContent.split("\n");
  }

  beforeEach(async () => {
    store = await import("../assets/js/locationStore.js");
    updater = createUpdater();
    jest.spyOn(updater, "getCachedMultiYearData").mockReturnValue([]);
    first = store.createLocationEntry();
    second = store.createLocationEntry();
    setCurve(first, "North", [[end, 100]]);
    setCurve(second, "South", [["2026-03-22", 99], ["2026-03-23", 101], [end, 120]]);
  });

  afterEach(() => {
    jest.restoreAllMocks();
    for (const site of store.getLocationsInOrder().slice(1)) store.deleteLocationEntry(site.id);
  });

  test("a warmer third site cannot change a pair's seven-day crossing to 25 days", async () => {
    const pair = (await compare(first)).find(line => line.includes("South"));
    expect(pair).toContain("7 Tage");
    setCurve(store.createLocationEntry(), "West", [
      ["2026-03-01", 100], ["2026-03-26", 120], [end, 160]
    ]);
    const withThird = await compare(first);
    expect(withThird).toContain(pair);
    expect(withThird.find(line => line.includes("West"))).toContain("29 Tage");
    expect((await compare(second)).find(line => line.includes("North"))).toContain("7 Tage");
  });

  test("adds late weather results without repeating the year comparison or updating another date", async () => {
    updater.setLocationId(first.id);
    updater.getCachedMultiYearData.mockReturnValue([
      { year: 2025, labels: ["15.3", "16.3"], gtsValues: [90, 100] }
    ]);
    setCurve(second, "South", [["2026-03-29", 101]]);
    await updater.step14bUpdateGtsComparison();
    const result = document.querySelector("#gts-year-comparison");
    expect(result.textContent).toContain("Gegenüber 2025");
    expect(result.textContent).not.toContain("South");
    setCurve(second, "South", [[end, 120]]);
    updater.refreshLocationComparison(new Date(2026, 2, 29));
    expect(result.textContent).not.toContain("South");
    updater.refreshLocationComparison(updater.currentEndDate);
    expect(result.textContent).toContain("South");
    expect(result.textContent.match(/Gegenüber 2025/g)).toHaveLength(1);
    expect(updater.getCachedMultiYearData).toHaveBeenCalledTimes(1);
  });

  test("excludes stale curves without a value on the selected day", async () => {
    setCurve(second, "South", [["2026-03-28", 101], ["2026-03-29", 110]]);
    expect((await compare(first)).join("")).not.toContain("South");
  });

  test("reports a crossing today without declaring different totals equal", async () => {
    setCurve(second, "South", [["2026-03-29", 99], [end, 114]]);
    const line = (await compare(first)).find(entry => entry.includes("South"));
    expect(line).toContain("14");
    expect(line).not.toContain("gleichauf");
  });

  test("reports identical totals explicitly and records both IDs without labels", async () => {
    const { setDebugEnabled, readDebugLog, clearDebugLog } = await import("../assets/js/debug.js");
    setCurve(second, "South", [[end, 100]]);
    setDebugEnabled(true);
    try {
      expect((await compare(first)).join("")).toContain("North ist gleichauf mit South.");
      const record = readDebugLog().find(item => item.event === "comparison.equal");
      expect(record).toMatchObject({ site: first.id, other: second.id, total: 100, otherTotal: 100 });
      expect(JSON.stringify(record)).not.toMatch(/North|South/);
    } finally {
      setDebugEnabled(false);
      clearDebugLog();
    }
  });

  test("quantifies a near tie and escapes user names", async () => {
    setCurve(second, "<b>South</b>", [[end, 100.5]]);
    const line = (await compare(first)).find(entry => entry.includes("South"));
    expect(line).toContain("fast gleichauf");
    expect(line).toContain("0,5 °Cd");
    expect(line).toContain("<b>South</b>");
    expect(document.querySelector("#gts-year-comparison b")).toBeNull();
  });
});

test('shows the same decimal precision as the site differences', () => {
  const updater = createUpdater();
  updater.step12UpdateErgebnisText([{ gts: 1012.95 }], updater.currentEndDate);
  expect(document.querySelector('#result').textContent).toContain('1012,95');
});
