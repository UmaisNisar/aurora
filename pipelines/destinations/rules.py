"""Safety excludes and access labels for candidate stops (docs/research/maps-routing-destinations.md §5.4, §6).

Pure functions over OSM tags and the protected areas a point falls in. Labels only ever move towards
caution: nothing here upgrades a status on inference, and park night access is never claimed from park type.
"""

import re

# The kinds of place a candidate may be (§6 rule 1, plan A2). Order = preference when points are merged.
KINDS = ["parking", "rest_area", "slipway", "viewpoint", "beach", "picnic_site"]
_KIND_TAGS = [
    ("amenity", "parking", "parking"),
    ("highway", "rest_area", "rest_area"),
    ("leisure", "slipway", "slipway"),
    ("tourism", "viewpoint", "viewpoint"),
    ("natural", "beach", "beach"),
    ("tourism", "picnic_site", "picnic_site"),
]

# Mirrors excludeReason in scripts/build-sites.ts (§6 rules 1-3), plus garages (no sky) below.
BLOCKED_ACCESS = re.compile(r"^(private|no|customers|delivery|agricultural|forestry|military)$")
STREET_PARKING = re.compile(r"^(street_side|lane|on_street)$")
GARAGE_PARKING = re.compile(r"^(underground|multi-storey)$")
# Mapped opening_hours: anything but exactly "24/7" (trimmed) may mean closed at night. Cautious on purpose: no
# parser, so "Mo-Su 00:00-24:00" or "24/7" with a comment also count. Same rule as scripts/build-sites.ts.
HOURS_REASON_MAX = 60


def hours_may_close(opening_hours: str | None) -> bool:
    return opening_hours is not None and opening_hours.strip() not in ("", "24/7")

PROVINCIAL_PARK = "provincial-park"
CONSERVATION_AREA = "conservation-area"
NATIONAL_PARK = "national-park"
PROTECTED_AREA = "protected-area"

REASON = {
    "closed-hours": "Mapped hours: {oh} — may be closed at night",
    PROVINCIAL_PARK: "Inside a provincial park — check this park's night rules",
    CONSERVATION_AREA: "Conservation area: posted hours apply, often dawn–dusk",
    "permit": "Mapped as permit only (access=permit)",
    NATIONAL_PARK: "Inside a national park or site — check this park's night rules",
    PROTECTED_AREA: "Inside a protected area — check its night rules",
    "public-parking": "Public parking, hours unknown",
    "not-mapped": "{kind}, access not mapped",
    "other-access": "{kind}, access={access}",
}
KIND_LABEL = {"parking": "Parking", "rest_area": "Rest area", "slipway": "Boat launch", "viewpoint": "Viewpoint",
              "beach": "Beach", "picnic_site": "Picnic site"}
# Mapped access values read as "open to the public". permissive (open until the owner says otherwise) counts.
PUBLIC_ACCESS = ("yes", "public", "permissive")

# Display order, best first. 0 is only ever reached by a curated, verified entry.
LABEL_RANK = {
    "verified-night-access": 0,
    "public-parking-hours-unknown": 1,
    "unknown": 2,
    "check-park-rules": 3,
    "permit-required": 4,
    "likely-closed": 5,
}


def kind_of(tags: dict[str, str]) -> str | None:
    for key, value, kind in _KIND_TAGS:
        if tags.get(key) == value:
            return kind
    return None


def exclude_reason(tags: dict[str, str]) -> str | None:
    """§6 rules 1-3 on the mapped tags. The reason a candidate must be dropped, or None."""
    if kind_of(tags) is None:
        return "not a parking area, viewpoint, beach, boat launch, picnic site or rest area"
    parking = tags.get("parking", "")
    if STREET_PARKING.match(parking):
        return f"parking={parking}"
    if tags.get("amenity") == "parking" and GARAGE_PARKING.match(parking):
        return f"parking={parking} (no open sky)"
    access = tags.get("access", "")
    if BLOCKED_ACCESS.match(access):
        return f"access={access}"
    if tags.get("landuse") == "military" or tags.get("military"):
        return "military"
    return None


def access_label(tags: dict[str, str], area_kinds: list[str]) -> dict:
    """Access status for one OSM point from its own tags and the protected-area kinds it lies in.

    Returns {status, likelyClosed, reason}. status is a core AccessStatus. The most cautious finding wins and
    every finding is listed in reason. likelyClosed marks provincial parks, conservation areas and mapped
    night-closing hours: shown greyed and never ranked first, but the status stays "check-park-rules" for parks
    because their night rules have not been checked for this place.
    """
    found: list[tuple[int, str, bool, str]] = []  # (caution, status, likelyClosed, reason)
    oh = tags.get("opening_hours")
    if hours_may_close(oh):
        oh = oh.strip()
        shown = oh if len(oh) <= HOURS_REASON_MAX else oh[: HOURS_REASON_MAX - 1] + "…"
        found.append((6, "posted-hours-closed-at-night", True, REASON["closed-hours"].format(oh=shown)))
    for kind in (PROVINCIAL_PARK, CONSERVATION_AREA):
        if kind in area_kinds:
            found.append((5, "check-park-rules", True, REASON[kind]))
    if tags.get("access") == "permit":
        found.append((4, "permit-required", False, REASON["permit"]))
    for kind in (NATIONAL_PARK, PROTECTED_AREA):
        if kind in area_kinds:
            found.append((3, "check-park-rules", False, REASON[kind]))
            break  # a national park is also a protected area; one line is enough
    if not found:
        kind, access = kind_of(tags), tags.get("access")
        if kind == "parking" and access in PUBLIC_ACCESS:
            found.append((1, "public-parking-hours-unknown", False, REASON["public-parking"]))
        elif access is None:
            found.append((2, "unknown", False, REASON["not-mapped"].format(kind=KIND_LABEL.get(kind or "", "Place"))))
        else:
            found.append((2, "unknown", False, REASON["other-access"].format(kind=KIND_LABEL.get(kind or "", "Place"), access=access)))
    found.sort(key=lambda f: -f[0])
    _, status, _, _ = found[0]
    return {
        "status": status,
        "likelyClosed": any(f[2] for f in found),
        "reason": "; ".join(f[3] for f in found),
    }


def most_cautious(labels: list[dict]) -> dict:
    """Label of merged points: the most cautious member's status. Reasons: every cautionary member's (park,
    permit, hours) when one applies, else those of the members at the worst rank."""
    worst = max(labels, key=label_rank)
    w = label_rank(worst)
    keep = [lab for lab in labels if (label_rank(lab) >= LABEL_RANK["check-park-rules"] if w >= LABEL_RANK["check-park-rules"]
                                      else label_rank(lab) == w)]
    reasons: list[str] = []
    for lab in sorted(keep, key=label_rank, reverse=True):
        for r in lab["reason"].split("; "):
            if r not in reasons:
                reasons.append(r)
    return {"status": worst["status"], "likelyClosed": any(lab["likelyClosed"] for lab in labels), "reason": "; ".join(reasons)}


def pipeline_marker_ok(kind: str, label: dict) -> bool:
    """A pipeline forecast site (and its marker) must be explicitly public parking, or a viewpoint, beach, boat
    launch, picnic site or rest area, and never likely closed or permit-only. Other stops stay candidates only."""
    if label_rank(label) >= LABEL_RANK["permit-required"]:  # never likely closed, posted closed or permit-only
        return False
    return label["status"] == "public-parking-hours-unknown" if kind == "parking" else kind in KIND_LABEL


def label_rank(label: dict) -> int:
    """0 best .. 5 worst. Likely-closed outranks every status, so it is never first while anything else exists."""
    if label["likelyClosed"] or label["status"] == "posted-hours-closed-at-night":
        return LABEL_RANK["likely-closed"]
    return LABEL_RANK[label["status"]]


def classify_protected(name: str, designation: str) -> str:
    """Kind of a protected-area polygon from its name and designation text (CPCAD TYPE_E or OSM tags)."""
    text = f"{name} {designation}".lower()
    if "provincial park" in text:
        return PROVINCIAL_PARK
    if "national park" in text or "national marine" in text or "national historic site" in text:
        return NATIONAL_PARK
    if "conservation area" in text:
        return CONSERVATION_AREA
    return PROTECTED_AREA
