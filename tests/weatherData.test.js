import { fetchHistoricalData, fetchRecentData } from "../assets/js/dataService.js";
import { fetchMergedWeatherData } from "../assets/js/weatherData.js";

jest.mock("../assets/js/dataService.js", () => ({
  ...jest.requireActual("../assets/js/dataService.js"),
  fetchHistoricalData: jest.fn(),
  fetchRecentData: jest.fn()
}));

describe("fetchMergedWeatherData", () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  test("fills missing historical temperatures without replacing measured values", async () => {
    fetchHistoricalData.mockResolvedValue({
      daily: {
        time: ["2026-03-28", "2026-03-29", "2026-03-30"],
        temperature_2m_mean: [8, null, 10]
      }
    });
    fetchRecentData.mockResolvedValue({
      daily: {
        time: ["2026-03-29", "2026-03-30"],
        temperature_2m_mean: [9, 99]
      }
    });

    const result = await fetchMergedWeatherData(
      48,
      9,
      new Date(2026, 2, 28),
      new Date(2026, 2, 30),
      new Date(2026, 2, 28),
      null,
      new Date(2026, 2, 30)
    );

    expect(result).toEqual({
      allDates: ["2026-03-28", "2026-03-29", "2026-03-30"],
      allTemps: [8, 9, 10],
      provisional: true
    });
    expect(fetchRecentData).toHaveBeenCalledWith(
      48, 9, new Date(2026, 2, 29), new Date(2026, 2, 29), null
    );
  });

  test("uses recent data when a current historical request fails", async () => {
    fetchHistoricalData.mockRejectedValue(new Error("archive unavailable"));
    fetchRecentData.mockResolvedValue({
      daily: {
        time: ["2026-03-30"],
        temperature_2m_mean: [12]
      }
    });

    const result = await fetchMergedWeatherData(
      48,
      9,
      new Date(2026, 2, 30),
      new Date(2026, 2, 30),
      new Date(2026, 2, 30),
      null,
      new Date(2026, 2, 30)
    );

    expect(result).toEqual({ allDates: ["2026-03-30"], allTemps: [12], provisional: true });
    expect(fetchRecentData).toHaveBeenCalledTimes(1);
  });

  test("requests disjoint gaps separately and preserves archived zeroes", async () => {
    const dates = ["2026-03-28", "2026-03-29", "2026-03-30"];
    fetchHistoricalData.mockResolvedValue({
      daily: { time: dates, temperature_2m_mean: [null, 0, null] }
    });
    fetchRecentData.mockResolvedValueOnce({
      daily: { time: [dates[0]], temperature_2m_mean: [3] }
    }).mockResolvedValueOnce({
      daily: { time: [dates[2]], temperature_2m_mean: [4] }
    });
    const first = new Date(2026, 2, 28);
    const last = new Date(2026, 2, 30);
    const result = await fetchMergedWeatherData(48, 9, first, last, first, null, new Date(2026, 2, 30, 12));
    expect(result).toEqual({ allDates: dates, allTemps: [3, 0, 4], provisional: true });
    expect(fetchRecentData.mock.calls.map(args => args.slice(2, 4))).toEqual([[first, first], [last, last]]);
  });

  test("rejects incomplete data instead of calculating with missing days", async () => {
    fetchHistoricalData.mockResolvedValue({
      daily: {
        time: ["2026-03-28", "2026-03-30"],
        temperature_2m_mean: [8, 10]
      }
    });
    fetchRecentData.mockResolvedValue({
      daily: {
        time: [],
        temperature_2m_mean: []
      }
    });

    await expect(fetchMergedWeatherData(
      48,
      9,
      new Date(2026, 2, 28),
      new Date(2026, 2, 30),
      new Date(2026, 2, 28),
      null,
      new Date(2026, 2, 30)
    )).rejects.toMatchObject({
      name: "OpenMeteoError"
    });
  });
});
