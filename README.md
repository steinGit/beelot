# BeeLot

BeeLot predicts flowering phases for beekeeping from the grassland temperature
sum (Grünland-Temperatur-Summe, GTS). It is a static website built with HTML,
CSS, and vanilla JavaScript.


## Website

https://www.beelot.de

The production site is hosted with GitHub Pages.

### Branches

```plaintext
"main" --> official current release
"dev"  --> current development
"v01"  --> version 0.1 (first release on Jan 1, 2025)
```


## Local development

Development and maintenance scripts support Node.js 22.13 or newer on the
Node.js 22 line, or Node.js 24 and newer, plus npm, Python 3, and Bash. The
website targets current versions of Chrome, Firefox, Safari, and Edge; legacy
browsers are not supported.

Install the exact JavaScript dependency versions and run the quality checks:

```bash
npm ci
npm test
npm run test:coverage
npm run lint
```

The coverage command enforces repository-wide thresholds and dedicated floors
for `main.js`, `settings.js`, `plotUpdater.js`, and `charts.js`. Tagged releases
run these checks, the suite in an alternate time zone, the dependency audit,
and the maintenance-script tests before the release job can start.

The scoped `js-yaml` override for `@istanbuljs/load-nyc-config` removes the
vulnerable `sprintf-js` dependency (GHSA-hp3w-g68c-fv3c) from the coverage tools.
The loader uses the compatible `load()` API. Remove the override when its
upstream dependency supports a version without the vulnerable dependency.

The development toolchain also pins patched versions of `glob` and `minimatch`
for Jest, coverage and ESLint, and `parse5` for jsdom. The upstream dependency
ranges still exclude the patched major versions. Verify these overrides with
the coverage, alternate time zone and lint checks on Node.js 22.13.0. Remove
each pin once the corresponding tools accept a patched version directly.

Serve the repository root over HTTP before testing the website in a browser.
Opening `index.html` directly does not reliably load the HTML fragments.

```bash
python3 -m http.server 8000
```

Then open `http://localhost:8000/`. Check both a narrow mobile-sized viewport
and a desktop viewport when changing layout or interaction behavior.

Additional maintenance checks:

```bash
python3 -m unittest discover -s scripts/tests -p 'test_*.py'
bash scripts/tests/test_sync_versions_max.sh
python3 scripts/sync_versions.py --source max --check
```

The live URL checker uses only the Python standard library. It performs network
requests and returns a nonzero status if a link cannot be validated:

```bash
python3 scripts/naturadb_url_check.py
```

## Languages and postal searches

German is the default. The flag buttons save the selected language in
`beelotLanguage`. The app uses German source text as the fallback for
`t()` and translates static text nodes and accessible labels during startup.
Keep placeholders such as `{days}` identical in the message catalog.
For another language, register its locale and messages in `assets/js/i18n.js`,
add the flag style, provide a matching FAQ template with the same anchors and
section order, and add the plant catalog and name handling in `plantNames.js`.
The reference list is shared across languages. German plant names remain the
storage keys. The optional `plantEn` field holds a user's English override.

Address searches accept a town, a postal code or both. The country defaults to
Germany. A postal code without a town or street selects the centre returned
for the postal area by Nominatim. A full address is tried first when all three
fields are present. A postal area is marked as such until a map point is chosen.

## Runtime data

BeeLot has no application server or user account. Locations, display settings,
plant settings, map state, and weather/location-name caches are stored in the
browser's `localStorage`. Stored data remains on that browser profile and is not
automatically synchronized to other devices.

The browser contacts these third-party services directly:

- Open-Meteo for historical and forecast temperatures
- Nominatim and Photon for forward and reverse geocoding
- OpenStreetMap/Leaflet infrastructure for map tiles
- unpkg and jsDelivr for browser libraries

Requests expose normal connection metadata to those providers and may include
coordinates or an address search. Do not store secrets in the browser data.

Weather requests use the same five decimal places as the map. Different
points may share a model grid cell. Open-Meteo adjusts for local elevation.

### Diagnostics

Under Technical settings → System, enable debug logging, return home and
reproduce the issue. Download JSON and turn logging off. Clear the log
separately. The opt-in log stays in local storage and retains up to 256
events or 128 Ki characters, discarding the oldest events first.

Schema 1 uses UTC timestamps and a page ID. Compare numeric request point
and grid IDs within the same page. Site IDs refer to BeeLot's internal
location entries. Weather events include the date range, variable, cache
status and elevation in metres when available. To replay a GTS result,
start on the recorded local calendar date and apply one daily mean in °C
per day, ignoring negative values. Weight January by 0.5, February by 0.75
and later months by 1. Round the accumulated result to two decimal places.
Keep diagnostic fields free of names, coordinates, URLs and exception text.

## Directory tree

```plaintext
beelot
   ├── assets/
   │   ├── css/                # Stylesheets
   │   ├── js/                 # JavaScript Files
   │   ├── img/                # Images (PNG, JPEG, SVG, etc.)
   ├── components/             # HTML-components
   ├── tests/                  # Unit Tests
   ├── .gitignore              # ignored files for git
   ├── README.md               # project description
   ├── scripts/                # some useful little helpers
   └── index.html              # starting page of the website
```


## Release workflow

- Releases are created via `scripts/release_from_dev.py`.
- The release version is the maximum found in `assets/js/version.js` and `package.json`
  after synchronizing both `dev` and `main`.
- The script synchronizes that version into `package-lock.json`, tags `v<version>`,
  and pushes.
- Run it from a clean worktree with `--dryrun` first. The script uses
  fast-forward-only pulls, resolves merge conflicts in favor of `dev`, and
  verifies that the resulting `main` tree is exactly the `dev` tree before
  tagging or pushing.
- GitHub Actions publishes a GitHub Release automatically on tag push.
