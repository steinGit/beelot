import { normalizeAddressFormData, resolvePostalAddress } from "../assets/js/addressNormalization";

const center = {
  lat: "51.0602264", lon: "13.7179472", type: "postal_code", addresstype: "postcode",
  address: { postcode: "01067", city: "Dresden", country_code: "de" }
};
const street = {
  lat: "51.05", lon: "13.73", type: "house",
  address: { ...center.address, road: "Testweg" }
};
const input = { street: "Testweg", city: "Dresden", postalCode: "01067", country: "Deutschland" };

test("accepts a pasted postcode or postcode and city, preserving leading zeros", () => {
  expect(normalizeAddressFormData({ city: " 01067 " })).toMatchObject({ postalCode: "01067", city: "" });
  expect(normalizeAddressFormData({ city: "01067 Dresden", street: input.street })).toEqual(input);
  expect(normalizeAddressFormData({ postalCode: " sw1a 1aa " }).postalCode).toBe("SW1A 1AA");
});

test.each(["", "Dresden"])("uses the street with a postcode and town '%s'", async city => {
  const search = jest.fn().mockResolvedValue([center, street]);
  const result = await resolvePostalAddress({ ...input, city }, search);
  expect(search).toHaveBeenCalledTimes(1);
  expect(search).toHaveBeenCalledWith({ postalCode: "01067", street: "Testweg", ...(city && { city }) });
  expect(result).toMatchObject({ lat: 51.05, lon: 13.73 });
  expect(result.normalized).toEqual(input);
});

test.each(["", "Dresden"])("never substitutes a postal centre for an unknown street in '%s'", async city => {
  const search = jest.fn().mockResolvedValue([center]);
  expect(await resolvePostalAddress({ ...input, city }, search)).toBeNull();
  expect(search).toHaveBeenCalledTimes(1);
});

test.each(["", "Dresden"])("uses only the postcode feature when the street is blank in '%s'", async city => {
  const search = jest.fn().mockResolvedValue([street, center]);
  const address = normalizeAddressFormData({ ...input, street: "  ", city });
  const result = await resolvePostalAddress(address, search);
  expect(search).toHaveBeenCalledWith({ postalCode: "01067" });
  expect(result).toMatchObject({
    lat: 51.0602264, lon: 13.7179472,
    normalized: { ...input, street: "", postalCenter: true }
  });
});

test("rejects malformed or mismatched results and offers genuinely distinct choices", async () => {
  const search = async () => [null, { ...center, lat: "" }, { ...center, lon: "181" },
    { ...center, address: { postcode: "01068" } },
    { ...center, address: { ...center.address, country_code: "us" } }];
  const area = { ...input, street: "" };
  expect(await resolvePostalAddress(area, search)).toBeNull();
  const options = await resolvePostalAddress(area, async () => [center, center, { ...center, lon: "13.71" }]);
  expect(options.ambiguous).toHaveLength(2);
});

test("keeps a postal selection through a location store reload", async () => {
  const store = await import("../assets/js/locationStore");
  store.updateLocation(store.getActiveLocationId(), location => {
    location.ui.address = { ...input, street: "", postalCenter: true };
  });
  jest.resetModules();
  const restored = await import("../assets/js/locationStore");
  expect(restored.getActiveLocation().ui.address).toEqual({ ...input, street: "", postalCenter: true });
});

test("uses the five-digit US postal area for ZIP+4 and retains the original entry", async () => {
  const search = jest.fn().mockResolvedValue([{ ...center, address: { country_code: "us", postcode: "02108" } }]);
  const result = await resolvePostalAddress({ country: "USA", postalCode: "02108-1234" }, search);
  expect(search).toHaveBeenCalledWith({ postalCode: "02108" });
  expect(result.normalized.postalCode).toBe("02108-1234");
});
