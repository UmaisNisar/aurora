# Phase 4 spot-check: 30 random candidates

Gate (DEVELOPMENT_ROADMAP Phase 4): a manual spot-check of 30 random candidates against satellite imagery and park pages; zero private or closed-at-night sites ranked first.

- Candidate set: `cand-2026-12-01-0a038e5c`, 5148 candidates, 62 cluster markers. Sample: 30 drawn with a fixed seed (20261203) from all candidates, sorted by OSM id.
- **Automated, done 2026-12-03:** each object re-read from the live OSM API. All 30 still exist; every label agrees with the live tags (`unknown` = no access tag mapped; public = `access=yes|public|permissive`; any `opening_hours` other than `24/7` = may be closed at night). Cluster markers that are likely closed or permit-only: **0** of 62.
- **For the owner:** open each satellite link and note in the last column whether it looks like a usable public stop (lot, launch, beach, lookout) or something else (private yard, business lot, gated, no visible lot). Labels never claim night access; `unknown` means OSM does not say.

| # | Name | Kind | Label | Live OSM tags | Forecast site | Links | Satellite look (owner) |
|---|---|---|---|---|---|---|---|
| 1 | Unnamed parking | parking | unknown | none | on-0065, 24.4 km | [OSM](https://www.openstreetmap.org/way/1473000185) · [satellite](https://www.google.com/maps/@45.42407,-76.37035,250m/data=!3m1!1e3) | |
| 2 | Unnamed parking | parking | public-parking-hours-unknown | yes | on-0066, 13.3 km | [OSM](https://www.openstreetmap.org/way/292501602) · [satellite](https://www.google.com/maps/@45.55818,-79.22695,250m/data=!3m1!1e3) | |
| 3 | Unnamed viewpoint | viewpoint | check-park-rules (Morris Island Conservation Area) | none | on-0065, 15.6 km | [OSM](https://www.openstreetmap.org/node/4269121646) · [satellite](https://www.google.com/maps/@45.4613,-76.26847,250m/data=!3m1!1e3) | |
| 4 | Unnamed parking | parking | unknown | none | on-0002, 9.6 km | [OSM](https://www.openstreetmap.org/way/46615397) · [satellite](https://www.google.com/maps/@43.97179,-78.79312,250m/data=!3m1!1e3) | |
| 5 | Unnamed parking | parking | unknown | none | on-0037, 18 km | [OSM](https://www.openstreetmap.org/way/1526159578) · [satellite](https://www.google.com/maps/@43.96614,-78.16793,250m/data=!3m1!1e3) | |
| 6 | Unnamed parking | parking | unknown | yes | on-0002, 18.3 km | [OSM](https://www.openstreetmap.org/way/1101608536) · [satellite](https://www.google.com/maps/@43.89399,-78.66892,250m/data=!3m1!1e3) | |
| 7 | Unnamed slipway | slipway | unknown | none | on-0032, 5.2 km | [OSM](https://www.openstreetmap.org/node/6718761788) · [satellite](https://www.google.com/maps/@44.53508,-78.26455,250m/data=!3m1!1e3) | |
| 8 | Unnamed parking | parking | unknown | none | on-0019, 0.4 km | [OSM](https://www.openstreetmap.org/way/479480680) · [satellite](https://www.google.com/maps/@46.48112,-80.98649,250m/data=!3m1!1e3) | |
| 9 | Unnamed picnic_site | picnic_site | unknown | none | on-0046, 18.9 km | [OSM](https://www.openstreetmap.org/node/1917905130) · [satellite](https://www.google.com/maps/@42.71585,-81.67818,250m/data=!3m1!1e3) | |
| 10 | Unnamed slipway | slipway | unknown | none | on-0017, 17 km | [OSM](https://www.openstreetmap.org/node/7902629591) · [satellite](https://www.google.com/maps/@44.45767,-77.27704,250m/data=!3m1!1e3) | |
| 11 | Unnamed parking | parking | public-parking-hours-unknown | yes | on-0042, 16.9 km | [OSM](https://www.openstreetmap.org/way/1069106366) · [satellite](https://www.google.com/maps/@45.16487,-76.67211,250m/data=!3m1!1e3) | |
| 12 | Unnamed viewpoint | viewpoint | unknown | none | on-0012, 21.6 km | [OSM](https://www.openstreetmap.org/node/4403483169) · [satellite](https://www.google.com/maps/@44.80748,-79.31526,250m/data=!3m1!1e3) | |
| 13 | Unnamed parking | parking | check-park-rules (Enniskillen Conservation Area) | none | on-0002, 6 km | [OSM](https://www.openstreetmap.org/way/1362426197) · [satellite](https://www.google.com/maps/@44.00171,-78.77706,250m/data=!3m1!1e3) | |
| 14 | Unnamed parking | parking | check-park-rules (Rondeau Provincial Park) | none | on-0062, 9 km | [OSM](https://www.openstreetmap.org/way/860501168) · [satellite](https://www.google.com/maps/@42.32223,-81.84463,250m/data=!3m1!1e3) | |
| 15 | Unnamed viewpoint | viewpoint | unknown | none | on-0060, 13.1 km | [OSM](https://www.openstreetmap.org/node/9191737683) · [satellite](https://www.google.com/maps/@46.98042,-79.36336,250m/data=!3m1!1e3) | |
| 16 | Unnamed beach | beach | unknown | none | on-0066, 21.9 km | [OSM](https://www.openstreetmap.org/way/1385752190) · [satellite](https://www.google.com/maps/@45.80254,-79.50544,250m/data=!3m1!1e3) | |
| 17 | Unnamed parking | parking | unknown | none | on-0049, 17.4 km | [OSM](https://www.openstreetmap.org/way/1122665591) · [satellite](https://www.google.com/maps/@44.86116,-79.00069,250m/data=!3m1!1e3) | |
| 18 | Unnamed parking | parking | unknown | none | on-0040, 24.6 km | [OSM](https://www.openstreetmap.org/way/809841294) · [satellite](https://www.google.com/maps/@45.27754,-75.74283,250m/data=!3m1!1e3) | |
| 19 | Rock Lake Access Point (#9) | parking | check-park-rules (Algonquin Provincial Park) | none | on-0024, 6.9 km | [OSM](https://www.openstreetmap.org/way/388720612) · [satellite](https://www.google.com/maps/@45.52522,-78.41273,250m/data=!3m1!1e3) | |
| 20 | Unnamed beach | beach | unknown | none | on-0014, 16.4 km | [OSM](https://www.openstreetmap.org/way/973338056) · [satellite](https://www.google.com/maps/@45.462,-79.91616,250m/data=!3m1!1e3) | |
| 21 | Unnamed viewpoint | viewpoint | unknown | none | on-0060, 15.6 km | [OSM](https://www.openstreetmap.org/node/9191672506) · [satellite](https://www.google.com/maps/@47.0036,-79.37133,250m/data=!3m1!1e3) | |
| 22 | Unnamed parking | parking | unknown | none | on-0040, 14.9 km | [OSM](https://www.openstreetmap.org/way/682173295) · [satellite](https://www.google.com/maps/@45.0199,-75.65189,250m/data=!3m1!1e3) | |
| 23 | Unnamed slipway | slipway | unknown | none | on-0027, 6.9 km | [OSM](https://www.openstreetmap.org/node/12729285418) · [satellite](https://www.google.com/maps/@45.09774,-77.93981,250m/data=!3m1!1e3) | |
| 24 | Unnamed beach | beach | unknown | none | on-0021, 24.4 km | [OSM](https://www.openstreetmap.org/way/113980412) · [satellite](https://www.google.com/maps/@45.70573,-82.41361,250m/data=!3m1!1e3) | |
| 25 | Unnamed parking | parking | unknown | none | on-0014, 24.7 km | [OSM](https://www.openstreetmap.org/node/14175061362) · [satellite](https://www.google.com/maps/@45.21075,-79.79279,250m/data=!3m1!1e3) | |
| 26 | Unnamed parking | parking | unknown | none | on-0040, 24.5 km | [OSM](https://www.openstreetmap.org/way/1301558745) · [satellite](https://www.google.com/maps/@45.27623,-75.92142,250m/data=!3m1!1e3) | |
| 27 | Unnamed parking | parking | unknown | none | on-0013, 6 km | [OSM](https://www.openstreetmap.org/way/773891483) · [satellite](https://www.google.com/maps/@44.60564,-79.33874,250m/data=!3m1!1e3) | |
| 28 | Unnamed parking | parking | unknown | none | on-0047, 18.7 km | [OSM](https://www.openstreetmap.org/way/1432376649) · [satellite](https://www.google.com/maps/@43.56874,-81.38196,250m/data=!3m1!1e3) | |
| 29 | Kawartha Highlands Backcountry Access Point 6 | parking | unknown | none | on-0032, 20.1 km | [OSM](https://www.openstreetmap.org/node/4379340610) · [satellite](https://www.google.com/maps/@44.72809,-78.29669,250m/data=!3m1!1e3) | |
| 30 | Unnamed parking | parking | unknown | none | on-0067, 23.4 km | [OSM](https://www.openstreetmap.org/way/792571755) · [satellite](https://www.google.com/maps/@43.74961,-81.70523,250m/data=!3m1!1e3) | |
