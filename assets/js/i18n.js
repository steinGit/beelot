import { messages } from "./locales/en.js";

const languages = {
  de: { label: "Deutsch", locale: "de-DE", messages: {} },
  en: { label: "English", locale: "en-GB", messages }
};
const preference = "beelotLanguage";
const switchKey = "beelotLanguageSwitch";

function readLanguage() {
  try {
    const value = localStorage.getItem(preference);
    return Object.hasOwn(languages, value) ? value : "de";
  } catch {
    return "de";
  }
}

export const language = readLanguage();
export const locale = languages[language].locale;

// German source strings double as the fallback. Replace named arguments once,
// so values (including custom location names) never act as format strings.
export function t(source, values) {
  const catalog = languages[language].messages;
  const text = Object.hasOwn(catalog, source) ? catalog[source] : source;
  return values ? text.replace(/\{(\w+)\}/g, (_, key) => values[key]) : text;
}

export function displayCountry(country) {
  return ["Deutschland", "Schweiz", "Österreich"].includes(country) ? t(country) : country;
}

export function displayLocation(name) {
  return name.replace(/^Standort (?=\d+$)/, t("Standort") + " ");
}

export function shortDate(date) {
  return language === "de" ? `${date.getDate()}.${date.getMonth() + 1}.`
    : date.toLocaleDateString(locale, { day: "numeric", month: "short" });
}

export function relativeDay(days) {
  if (days === 0) return t("Heute");
  if (days === 1) return t("Morgen");
  if (days === -1) return t("Gestern");
  return days > 0 ? t("In {days} Tagen", { days }) : t("Vor {days} Tagen", { days: -days });
}

// Translate the initial, authored HTML only, before controllers render user data.
// Preserve nested controls, links and whitespace around inline elements.
export function translateMarkup(root) {
  if (!root || language === "de") return;
  if (root.nodeType === Node.TEXT_NODE) {
    const key = root.data.trim().replace(/\s+/g, " ");
    const translated = t(key);
    if (translated !== key) root.data = root.data.replace(root.data.trim(), () => translated);
    return;
  }
  if (root.nodeType !== Node.ELEMENT_NODE || root.matches("script, style, template, [translate=no]")) return;
  for (const attr of ["aria-label", "placeholder", "alt", "title"]) {
    if (root.hasAttribute(attr)) root.setAttribute(attr, t(root.getAttribute(attr)));
  }
  root.childNodes.forEach(translateMarkup);
}

export function localizePage() {
  document.documentElement.lang = language;
  document.title = t(document.title);
  translateMarkup(document.body);
  const help = document.getElementById(`faq-${language}`);
  if (help) document.querySelector(".faq-section").replaceWith(help.content);
  restoreSections();
  window.addEventListener("pageshow", event => {
    if (event.persisted && readLanguage() !== language) window.location.reload();
  });
}

// Both FAQ versions have the same section order. Restore the open answers
// and settings panels on a language change, but not on an ordinary visit.
const sectionSelector = ".faq-section details, .settings-heading";

function rememberSections() {
  const sections = Array.from(document.querySelectorAll(sectionSelector));
  if (!sections.length) return;
  const states = sections.map(el => el.open || el.getAttribute("aria-expanded") === "true" ? "1" : "0");
  sessionStorage.setItem(switchKey, states.join(""));
}

function restoreSections() {
  const sections = document.querySelectorAll(sectionSelector);
  if (!sections.length) return;
  try {
    const states = sessionStorage.getItem(switchKey);
    sessionStorage.removeItem(switchKey);
    if (!states || states.length !== sections.length || /[^01]/.test(states)) return;
    sections.forEach((element, index) => {
      if (states[index] !== "1") return;
      if (element.tagName === "DETAILS") element.open = true;
      else document.addEventListener("DOMContentLoaded", () => element.click(), { once: true });
    });
  } catch {
    // The page can still open with collapsed sections if storage is unavailable.
  }
}

export function isLanguageSwitch() {
  try {
    const switched = sessionStorage.getItem(switchKey) === language;
    sessionStorage.removeItem(switchKey);
    return switched;
  } catch {
    return false;
  }
}

export function setupLanguageSwitcher() {
  const header = document.querySelector("#header-placeholder header");
  if (!header || !header.querySelector("nav")) return;
  const group = document.createElement("div");
  group.className = "language-switcher";
  group.setAttribute("role", "group");
  group.setAttribute("aria-label", t("Sprache"));
  for (const [code, { label }] of Object.entries(languages)) {
    const button = document.createElement("button");
    button.type = "button";
    button.lang = code;
    button.title = label;
    button.setAttribute("aria-label", label);
    button.setAttribute("aria-pressed", String(language === code));
    button.addEventListener("click", () => {
      if (language === code) return;
      try {
        localStorage.setItem(preference, code);
        if (document.getElementById("datum")) sessionStorage.setItem(switchKey, code);
        else rememberSections();
      } catch {
        window.alert(t("Die Sprache konnte nicht gespeichert werden."));
        return;
      }
      window.location.reload();
    });
    group.append(button);
  }
  header.append(group);
}
