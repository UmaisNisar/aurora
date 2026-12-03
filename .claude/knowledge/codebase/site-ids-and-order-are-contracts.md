# Forecast-site ids and catalog order are contracts; mapped hours mean "may be closed"

**When this matters:** rebuilding `pipelines/destinations` (monthly or after a rule change), editing
`data/sites/site-ids.json` or `data/sites/forecast-sites.json`, or changing access-label rules.

- **An id is published as soon as a catalog containing it is deployed**, committed or logged. From then on
  it names that OSM object forever. Never reset or hand-edit `site-ids.json` to make ids "consecutive":
  the forecast log and verification key on `siteId` and fetch truth at the site's coordinates, and a
  phone can hold a cached candidate tile from the previous build while loading the new `sites.json`.
  Dropped ids are retired; a new pick gets the next unused id.
- **Catalog order is the Worker's shard layout** (31 points per Open-Meteo shard, by index). Seeds come
  first in `seed-sites.json` order; a surviving site keeps its index; a new site takes a vacated slot or
  is appended. The Worker stores a hash of each shard's points in KV metadata and refetches a shard whose
  points changed, so a changed slot costs one refetch, not a day without data.
- **Any `opening_hours` other than exactly `24/7` → `posted-hours-closed-at-night`** ("Mapped hours: …
  — may be closed at night"). There is no hours parser; the old regex missed `06:00-23:00` and every
  day-prefixed value (422 of 473 candidates with hours). A lot mapped "open all day" in another syntax
  shows as possibly closed: cautious on purpose.
- Untagged lots are `unknown` ("Parking, access not mapped"), never "Public parking": public needs
  `access=yes|public|permissive`.

**How we found out:** Phase 4 independent review, 2026-12-03. The first finding was a deployed forecast
site (an Ottawa city lot, `opening_hours=06:00-23:00`) labelled public. The second was a registry reset
after the catalog had already been deployed for 1.5 h: five ids pointed at different places, one 250 km
away. The fix rebuilt the registry from the deployed `sites.json` and gave new picks on-0065 and up.
