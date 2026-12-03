"""Stable forecast-site ids: data/sites/site-ids.json maps an OSM object ("way/123") to "on-NNNN".

The registry is append-only. An id is never reassigned and never reused, even after its object stops being a
forecast site, so a monthly rebuild keeps every surviving site's id and the forecast log stays comparable.
"""

import re

ID_RE = re.compile(r"^on-(\d{4})$")


def _number(site_id: str) -> int:
    m = ID_RE.match(site_id)
    if not m:
        raise ValueError(f"bad site id {site_id!r}")
    return int(m.group(1))


def assign_ids(registry: dict, osm_keys: list[str]) -> tuple[dict, dict[str, str]]:
    """Ids for osm_keys (in the given order). Returns (new registry, {osm key: id}); the input is not changed.

    registry = {"ids": {osm key: id}, "retired": [ids never to hand out]}. One id = one OSM object, forever:
    an object keeps its id on every rebuild, and an object picked for the first time always gets a new id, after
    the highest id ever registered or retired. An id whose object is no longer picked is never handed to another.
    """
    ids = dict(registry.get("ids", {}))
    retired = list(registry.get("retired", []))
    if len(set(ids.values())) != len(ids):
        raise ValueError("registry maps two OSM objects to one id")
    used = set(ids.values()) | set(retired)
    nxt = max((_number(i) for i in used), default=0) + 1
    out: dict[str, str] = {}
    for key in osm_keys:
        if key not in ids:
            if nxt > 9999:
                raise ValueError("site ids exhausted (on-9999)")
            ids[key] = f"on-{nxt:04d}"
            nxt += 1
        out[key] = ids[key]
    new = {**registry, "ids": dict(sorted(ids.items(), key=lambda kv: kv[1])), "retired": sorted(retired)}
    return new, out


def order_sites(previous: list[str], current: list[str], max_sites: int = 93) -> tuple[list[str], list[str], list[dict]]:
    """Catalog order for the current site ids (the Worker cuts its point shards by this order).

    Every id that was in `previous` keeps its index. New ids (in `current` order) first fill the slots of ids that
    left, then go at the end. A slot that cannot be filled is closed up, which shifts the ids after it; those are
    returned as `shifted` so the build can report them. Returns (order, shifted, reused slots); a reused slot is
    {slot, was: the dropped id, now: the new id}. Ids themselves are never reused (assign_ids).
    """
    now = set(current)
    slots: list[str | None] = [i if i in now else None for i in previous]
    new = [i for i in current if i not in set(previous)]
    reused: list[dict] = []
    for k, s in enumerate(slots):
        if s is None and new:
            slots[k] = new.pop(0)
            reused.append({"slot": k, "was": previous[k], "now": slots[k]})
    slots.extend(new)
    shifted: list[str] = []
    gap = False
    for s in slots:
        if s is None:
            gap = True
        elif gap:
            shifted.append(s)
    order = [s for s in slots if s is not None]
    if len(order) > max_sites:
        raise ValueError(f"{len(order)} sites > {max_sites}")
    return order, shifted, reused
