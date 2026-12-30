import { language } from "./i18n.js";
import { plants } from "./locales/plants.en.js";

export function plantName(row) {
  if (language !== "en") return row.plant;
  if (row.plantEn) return row.plantEn;
  return Object.hasOwn(plants, row.plant) ? plants[row.plant] : row.plant;
}
