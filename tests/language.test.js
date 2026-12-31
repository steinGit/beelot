import { readFileSync } from "node:fs";
import { defaultTrachtData } from "../assets/js/tracht_data";
import { plants } from "../assets/js/locales/plants.en";
import { messages } from "../assets/js/locales/en";

function loadPage(path) {
  const page = new DOMParser().parseFromString(readFileSync(path, "utf8"), "text/html");
  document.title = page.title;
  document.body.innerHTML = page.body.innerHTML;
}

beforeEach(() => {
  jest.resetModules();
  localStorage.clear();
  sessionStorage.clear();
  localStorage.setItem("beelotLanguage", "en");
});

test.each([null, "fr", "constructor"])("defaults to German for %s", async value => {
  if (value) localStorage.setItem("beelotLanguage", value);
  else localStorage.removeItem("beelotLanguage");
  const { language, t, displayLocation } = await import("../assets/js/i18n");
  expect(language).toBe("de");
  expect(t("Löschen")).toBe("Löschen");
  expect(displayLocation("Standort 1")).toBe("Standort 1");
});

test("uses English on the initial page and freshly fetched header and footer", async () => {
  loadPage("index.html");
  global.fetch = jest.fn(async path => ({ ok: true, text: async () => readFileSync(path, "utf8") }));
  const { loadPageFooter, loadPageHeader } = await import("../assets/js/pageFragments");
  await Promise.all([loadPageHeader("1"), loadPageFooter()]);
  expect(document.documentElement.lang).toBe("en");
  expect(document.querySelector('button[lang="en"]').getAttribute("aria-pressed")).toBe("true");
  expect(document.querySelector('button[lang="de"]').getAttribute("aria-label")).toBe("Deutsch");
  expect(document.querySelector("header nav img").alt).toBe("Settings");
  expect(document.querySelector("footer a").textContent).toBe("Legal notice");
  expect(document.querySelector("#address-plz").labels[0].textContent).toContain("ZIP");
  expect(document.querySelector("#datum").getAttribute("aria-label")).toContain("beekeeping");
  expect(document.querySelector("#show-gts-prediction").labels[0].textContent).toContain("Show forecast");
  expect(document.querySelector("#show-gts-prediction").checked).toBe(true);
});

test("keeps all help sections, anchors, images and references across languages", async () => {
  loadPage("components/faq.html");
  const references = document.querySelector(".weiterfuehrende-quellen").innerHTML;
  const structure = () => ({
    topics: document.querySelectorAll("details").length,
    anchors: Array.from(document.querySelectorAll("details[id]"), node => node.id),
    links: Array.from(document.querySelectorAll("main a"), node => node.getAttribute("href")).sort(),
    images: Array.from(document.querySelectorAll("main img"), node => node.getAttribute("src")).sort()
  });
  const german = structure();
  const { localizePage } = await import("../assets/js/i18n");
  localizePage();
  expect(structure()).toEqual(german);
  expect(document.querySelector(".weiterfuehrende-quellen").innerHTML).toBe(references);
  expect(document.querySelector("#faq-address").textContent).toContain("postal code");
  expect(document.querySelector("#faq-winter-treatment").textContent).toContain("broodless");
});

test("all built-in entries have English names and custom labels remain literal", async () => {
  const { plantName } = await import("../assets/js/plantNames");
  defaultTrachtData.forEach(row => {
    expect(Object.hasOwn(plants, row.plant)).toBe(true);
    expect(plantName(row)).toBeTruthy();
  });
  expect(plantName({ plant: "Hasel" })).toBe("Hazel");
  expect(plantName({ plant: "constructor" })).toBe("constructor");
  expect(plantName({ plant: "My apple" })).toBe("My apple");
});

test("keeps the original name and URL when editing the English label", async () => {
  loadPage("components/einstellungen.html");
  const { localizePage } = await import("../assets/js/i18n");
  localizePage();
  const { populateTrachtTable } = await import("../assets/js/settings");
  const row = defaultTrachtData.find(entry => entry.plant === "Hasel");
  localStorage.setItem("trachtData", JSON.stringify([row]));
  populateTrachtTable([row]);
  const input = document.querySelector('input[aria-label="Plant, row 1"]');
  expect(input.value).toBe("Hazel");
  input.value = "Common hazel";
  input.dispatchEvent(new Event("change"));
  const [stored] = JSON.parse(localStorage.getItem("trachtData"));
  expect(stored).toEqual({ ...row, plantEn: "Common hazel" });
  jest.resetModules();
  localStorage.setItem("beelotLanguage", "de");
  const { plantName } = await import("../assets/js/plantNames");
  expect(plantName(stored)).toBe("Hasel");
});

test("translates forecast labels, recommendations and dates without touching links", async () => {
  document.body.innerHTML = '<section class="hinweis-section"></section>';
  const { updateHinweisSection } = await import("../assets/js/information");
  const row = defaultTrachtData.find(entry => entry.plant === "Hasel");
  const custom = { ...row, plantEn: "<img src=x>", url: "" };
  localStorage.setItem("trachtData", JSON.stringify([row, defaultTrachtData[0], custom]));
  await updateHinweisSection([{ date: "2025-01-01", gts: 65 }], new Date(2025, 0, 1), {
    prediction: { points: Array.from({ length: 14 }, (_, day) => ({
      date: "2025-01-" + String(day + 2).padStart(2, "0"), gts: 400 + day
    })) }
  });
  const section = document.querySelector(".hinweis-section");
  expect(section.textContent).toContain("Today, 1 Jan");
  expect(section.textContent).toContain("Tomorrow, 2 Jan");
  expect(section.textContent).toContain("Recommendation: Add honey supers");
  expect(section.textContent).toContain("<img src=x>");
  expect(section.querySelector("img")).toBeNull();
  expect(section.querySelector("td a").href).toBe(row.url);
  expect(section.querySelector("td a").textContent).toBe("Hazel");
});

test("all translations preserve the format arguments", () => {
  const keys = text => (text.match(/\{\w+\}/g) || []).sort();
  for (const [source, translated] of Object.entries(messages)) {
    expect(keys(translated)).toEqual(keys(source));
  }
});

test("uses 2027 for the copyright in both languages", async () => {
  loadPage("components/impressum.html");
  expect(document.body.textContent).toContain("Copyright (c) 2027");
  (await import("../assets/js/i18n")).localizePage();
  expect(document.body.textContent).toContain("Copyright (c) 2027");
});
