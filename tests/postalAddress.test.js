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

test("uses a postcode feature without a city, even when a street was entered", async () => {
  const search = jest.fn().mockResolvedValue([street, center]);
  const result = await resolvePostalAddress({ ...input, city: "" }, search);
  expect(search).toHaveBeenCalledWith({ postalCode: "01067" });
  expect(result).toMatchObject({
    lat: 51.0602264, lon: 13.7179472,
    normalized: { ...input, street: "", postalCenter: true }
  });
});

test("tries the full address before falling back to the area", async () => {
  const search = jest.fn().mockResolvedValueOnce([street]).mockResolvedValueOnce([]).mockResolvedValueOnce([center]);
  expect((await resolvePostalAddress(input, search)).lat).toBe(51.05);
  expect(search).toHaveBeenCalledWith({ postalCode: "01067", city: "Dresden", street: "Testweg" });
  expect((await resolvePostalAddress(input, search)).normalized.postalCenter).toBe(true);
});

test("rejects malformed or mismatched results and offers genuinely distinct choices", async () => {
  const search = async () => [null, { ...center, lat: "" }, { ...center, lon: "181" },
    { ...center, address: { postcode: "01068" } },
    { ...center, address: { ...center.address, country_code: "us" } }];
  expect(await resolvePostalAddress(input, search)).toBeNull();
  const options = await resolvePostalAddress(input, async () => [center, center, { ...center, lon: "13.71" }]);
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
