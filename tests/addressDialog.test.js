import { readFileSync } from "node:fs";

jest.mock("../assets/js/plotUpdater.js", () => ({
  PlotUpdater: jest.fn().mockImplementation(() => ({
    run: jest.fn().mockResolvedValue(undefined)
  }))
}));

const field = id => document.getElementById("address-" + id);
const match = {
  type: "postcode", lat: "42.35", lon: "-71.06",
  address: { postcode: "02108", city: "Boston", country_code: "us" }
};
const reply = results => ({ ok: true, json: async () => results });

beforeEach(async () => {
  jest.useFakeTimers();
  jest.resetModules();
  global.fetch = jest.fn();
  localStorage.clear();
  localStorage.setItem("beelotLanguage", "en");
  const page = new DOMParser().parseFromString(readFileSync("index.html", "utf8"), "text/html");
  document.body.innerHTML = page.body.innerHTML;
  await import("../assets/js/main");
  document.dispatchEvent(new Event("DOMContentLoaded"));
  document.getElementById("adresse-eingeben-btn").click();
});

afterEach(() => {
  jest.useRealTimers();
});

test("submits a ZIP with Enter, saves its centre and offers a fresh search", async () => {
  const { getActiveLocation } = await import("../assets/js/locationStore");
  expect(field("land").value).toBe("Germany");
  field("land").value = "USA";
  field("plz").value = "02108";
  fetch.mockResolvedValueOnce(reply([match]));
  field("plz").dispatchEvent(new KeyboardEvent("keydown", { key: "Enter" }));
  await jest.advanceTimersByTimeAsync(600);
  expect(fetch).toHaveBeenCalledTimes(1);
  const [url, options] = fetch.mock.calls[0];
  const params = new URL(url).searchParams;
  expect(params.get("postalcode")).toBe("02108");
  expect(params.get("countrycodes")).toBe("us");
  expect(params.has("q")).toBe(false);
  expect(params.has("city")).toBe(false);
  expect(options.headers["Accept-Language"]).toBe("en");
  expect(getActiveLocation().coordinates).toEqual({ lat: 42.35, lon: -71.06 });
  expect(getActiveLocation().ui.address).toMatchObject({ postalCenter: true, postalCode: "02108" });
  document.getElementById("adresse-eingeben-btn").click();
  expect(field("plz").value).toBe("02108");
  expect(field("ort").value).toBe("Boston");
  field("clear-btn").click();
  expect(field("plz").value).toBe("");
  expect(field("ort").value).toBe("");
  expect(field("land").value).toBe("USA");
});

test("validates missing and unknown postcodes without selecting a random town", async () => {
  field("apply-btn").click();
  expect(field("status").textContent).toContain("town or postal code");
  expect(fetch).not.toHaveBeenCalled();
  field("plz").value = "00000";
  fetch.mockResolvedValueOnce(reply([]));
  field("apply-btn").click();
  await jest.advanceTimersByTimeAsync(10);
  expect(field("status").textContent).toContain("Postal code not found");
  expect(field("apply-btn").disabled).toBe(false);
  expect(field("popup").getAttribute("aria-hidden")).toBe("false");
});

test("discards delayed answers when the dialog is closed", async () => {
  const { getActiveLocation } = await import("../assets/js/locationStore");
  field("ort").value = "02108";
  field("land").value = "USA";
  fetch.mockResolvedValueOnce(reply([match]));
  field("apply-btn").click();
  field("close-btn").click();
  await jest.advanceTimersByTimeAsync(600);
  expect(getActiveLocation().coordinates).toBeNull();
  expect(localStorage.getItem("beelotAddressSuggestion")).toBeNull();
});

test("selecting a matching street does not restart the ambiguity search", async () => {
  const { getActiveLocation } = await import("../assets/js/locationStore");
  field("ort").value = "Boston";
  field("land").value = "USA";
  field("plz").value = "02108";
  field("strasse").value = "Example";
  const street = { ...match, type: "highway", category: "highway" };
  fetch.mockResolvedValueOnce(reply([
    { ...street, display_name: "A" },
    { ...street, lat: "42.36", display_name: "B" }
  ]));
  field("apply-btn").click();
  await jest.advanceTimersByTimeAsync(10);
  const params = new URL(fetch.mock.calls[0][0]).searchParams;
  expect(params.get("street")).toBe("Example");
  expect(params.get("city")).toBe("Boston");
  expect(params.get("postalcode")).toBe("02108");
  expect(field("choice-select").options).toHaveLength(2);
  field("choice-select").selectedIndex = 1;
  field("choice-apply-btn").click();
  await jest.advanceTimersByTimeAsync(600);
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(getActiveLocation().coordinates.lat).toBe(42.36);
});

test("submits a street and house number without a town and keeps the address on a failed retry", async () => {
  const { getActiveLocation } = await import("../assets/js/locationStore");
  field("land").value = "USA";
  field("plz").value = "02108";
  field("strasse").value = "12 Example Road";
  const house = { ...match, type: "house", lat: "42.36",
    address: { ...match.address, road: "Example Road", house_number: "12" } };
  fetch.mockResolvedValueOnce(reply([match, house]));
  field("apply-btn").click();
  await jest.advanceTimersByTimeAsync(600);
  const params = new URL(fetch.mock.calls[0][0]).searchParams;
  expect(params.get("street")).toBe("12 Example Road");
  expect(params.get("postalcode")).toBe("02108");
  expect(params.has("city")).toBe(false);
  expect(getActiveLocation().coordinates.lat).toBe(42.36);
  expect(getActiveLocation().ui.address.street).toBe("12 Example Road");
  expect(getActiveLocation().ui.address.postalCenter).toBeUndefined();

  document.getElementById("adresse-eingeben-btn").click();
  field("strasse").value = "Unknown Road";
  fetch.mockResolvedValueOnce(reply([match]));
  field("apply-btn").click();
  await jest.advanceTimersByTimeAsync(600);
  expect(fetch).toHaveBeenCalledTimes(2);
  expect(field("status").textContent).toContain("Street address not found");
  expect(field("popup").getAttribute("aria-hidden")).toBe("false");
  expect(field("strasse").value).toBe("Unknown Road");
  expect(getActiveLocation().coordinates.lat).toBe(42.36);
  expect(getActiveLocation().ui.address.street).toBe("12 Example Road");
});
