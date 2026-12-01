# Seed-site magnetic latitude is computed only up to 2028-12-01

**When this matters:**
- live mode starts showing "Can't tell" everywhere with a missing-mlat disclosure;
- adding or moving sites;
- after mid-January 2029.

- `data/sites/seed-sites.json` holds AACGM-v2 magnetic latitude per site for fixed dates:
  - the replay and recorded dates;
  - the 1st of every month from 2026-12-01 to 2028-12-01.
- Live bundles use the computed date nearest to `referenceNow`, within 45 days (`MLAT_MAX_DAYS`), and
  disclose which date they used. Past that window, mlat is missing and every site is Can't tell.
  Recorded and replay bundles use their exact date only.
- **Extend it** with `pipelines/aacgm/add_mlat.py` (its git-ignored `.venv` has aacgmv2 2.7.1).
  - Pass the dates you want, with the "current" date last: the script sets the top-level `mlat`
    from the last date.
  - The script writes LF. It used to write CRLF on Windows.
- aacgmv2 refuses dates from 2030 on ("Date out of bounds … [1990-2030)"). Dates after 2025 rest on
  IGRF-14's predicted secular variation, not observations. The drift is about 0.16° over two years.

**How we found out:** Phase 2 data work, 2026-11-30. The first live build showed every value would
be missing from 2026-12-01.
