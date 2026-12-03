# Open-Meteo bills hourly series (variables × models) per location

**When this matters:** adding a variable or a model to any Open-Meteo request, or changing the site count.

- The weighted cost of a request is per location, and a location costs 1 while it asks for ≤ 10 hourly series,
  where series = variables × models. The sky request asks 5 variables × 2 models (GEM, GFS) = 10 series = weight 1;
  adding `temperature_2m` and `wind_speed_10m` made it 14 series = **1.4** per location (measured from the
  `x-ratelimit-cost` header, 2026-12-03). 6 × 2 = 1.2; 7 × 1 = 1.0.
- One request cannot give the two models different variable lists, so a GEM-only side request for 2 variables
  (weight 1) costs more than adding them to the shared request (+0.4).
- Daily budget at 62 sites (2 shards of 31): sky 24 × 31 × 1.4 × 2 ≈ 2,083 + ensemble ≈ 1,265 + ERA5 ≈ 186
  ≈ 3,534 of the free 10,000; the Worker's hard stop is 5,500 (`OM_DAILY_BUDGET`). The busiest minute is one
  ensemble shard (≈ 158) against the 600-per-minute limit.

**How we found out:** Phase 5, measuring one request per variant against the live API before adding the trip
variables.
