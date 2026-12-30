import { readFileSync } from "node:fs";

jest.mock("../assets/js/plotUpdater.js", () => ({
  PlotUpdater: jest.fn().mockImplementation(() => ({
    invalidatePendingDisplay: jest.fn(),
    run: jest.fn().mockResolvedValue(undefined),
    setLocationId: jest.fn()
  }))
}));

describe("permanent location synchronization", () => {
  beforeEach(() => {
    localStorage.clear();
    jest.resetModules();
    const source = readFileSync("index.html", "utf8");
    const parsed = new DOMParser().parseFromString(source, "text/html");
    document.body.innerHTML = parsed.body.innerHTML;
  });

  test("synchronizes date and visualization settings without a toggle", async () => {
    localStorage.setItem("beelotStandortSync", "false");
    const store = await import("../assets/js/locationStore.js");
    const { PlotUpdater } = await import("../assets/js/plotUpdater.js");
    await import("../assets/js/main.js");
    document.dispatchEvent(new Event("DOMContentLoaded"));

    store.createLocationEntry();
    const datumInput = document.getElementById("datum");
    const updater = PlotUpdater.mock.results[0].value;
    const runCount = updater.run.mock.calls.length;
    datumInput.value = "0202-10-01";
    datumInput.dispatchEvent(new Event("change"));

    expect(datumInput.min).toBe("1940-01-01");
    expect(updater.run).toHaveBeenCalledTimes(runCount);

    datumInput.value = "2026-09-30";
    datumInput.dispatchEvent(new Event("change"));
    document.getElementById("toggle-gts-plot").click();

    const locations = store.getLocationsInOrder();
    expect(locations).toHaveLength(2);
    locations.forEach((location) => {
      expect(location.ui.selectedDate).toBe("2026-09-30");
      expect(location.ui.gtsPlotVisible).toBe(true);
    });

    const validRunCount = updater.run.mock.calls.length;
    datumInput.value = "1962-02-30";
    datumInput.dispatchEvent(new Event("change"));
    datumInput.dispatchEvent(new Event("blur"));
    expect(datumInput.value).toBe("2026-09-30");
    expect(updater.run).toHaveBeenCalledTimes(validRunCount);
    expect(document.getElementById("standort-sync-toggle")).toBeNull();
  });

  test.each(["add", "remove"])("keeps the selected date and activates the right tab on %s", async action => {
    const store = await import("../assets/js/locationStore.js");
    const { PlotUpdater } = await import("../assets/js/plotUpdater.js");
    const first = store.getActiveLocationId();
    if (action === "remove") store.createLocationEntry();
    await import("../assets/js/main.js");
    document.dispatchEvent(new Event("DOMContentLoaded"));
    const updater = PlotUpdater.mock.results.at(-1).value;
    const date = document.getElementById("datum");
    date.value = "2024-02-29";
    date.dispatchEvent(new Event("change"));
    const range = document.getElementById("zeitraum");
    range.value = "14";
    range.dispatchEvent(new Event("change"));

    if (action === "remove") {
      const current = store.getActiveLocationId();
      document.getElementById("location-tab-remove").click();
      document.getElementById("confirm-modal-cancel").click();
      await Promise.resolve();
      expect(store.getActiveLocationId()).toBe(current);
      expect(date.value).toBe("2024-02-29");
    }
    const runs = updater.run.mock.calls.length;
    document.getElementById("location-tab-" + action).click();
    if (action === "remove") document.getElementById("confirm-modal-accept").click();
    await Promise.resolve();

    const active = store.getActiveLocationId();
    if (action === "add") expect(active).not.toBe(first);
    else expect(active).toBe(first);
    expect(document.querySelector(".location-tab.active").dataset.locationId).toBe(active);
    expect(document.getElementById("location-panel").getAttribute("aria-labelledby")).toBe("location-tab-" + active);
    expect(updater.setLocationId).toHaveBeenLastCalledWith(active);
    expect(updater.run).toHaveBeenCalledTimes(runs + 1);
    expect(date.value).toBe("2024-02-29");
    expect(range.value).toBe("14");
    const saved = JSON.parse(localStorage.getItem("beelotLocations"));
    expect(saved.order).toHaveLength(action === "add" ? 2 : 1);
    for (const id of saved.order) {
      expect(saved.locations[id].ui).toMatchObject({ selectedDate: "2024-02-29", zeitraum: "14" });
    }
  });

  test("moves the selected date through the real page controls", async () => {
    const store = await import("../assets/js/locationStore.js");
    const { PlotUpdater } = await import("../assets/js/plotUpdater.js");
    await import("../assets/js/main.js");
    document.dispatchEvent(new Event("DOMContentLoaded"));
    const updater = PlotUpdater.mock.results[0].value;
    const datumInput = document.getElementById("datum");

    datumInput.value = "2026-03-01";
    datumInput.dispatchEvent(new Event("change"));
    document.getElementById("datum-minus").click();
    expect(datumInput.value).toBe("2026-02-28");
    expect(store.getActiveLocation().ui.selectedDate).toBe("2026-02-28");

    document.getElementById("datum-plus").click();
    expect(datumInput.value).toBe("2026-03-01");
    expect(store.getActiveLocation().ui.selectedDate).toBe("2026-03-01");
    expect(updater.run).toHaveBeenCalled();
  });
});
