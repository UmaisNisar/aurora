import pytest

import rules


@pytest.mark.parametrize("tags, reason", [
    ({"amenity": "parking"}, None),
    ({"tourism": "viewpoint"}, None),
    ({"leisure": "slipway"}, None),
    ({"highway": "rest_area"}, None),
    ({"amenity": "bench"}, "not a parking area, viewpoint, beach, boat launch, picnic site or rest area"),
    ({"amenity": "parking", "parking": "street_side"}, "parking=street_side"),
    ({"amenity": "parking", "parking": "lane"}, "parking=lane"),
    ({"amenity": "parking", "parking": "underground"}, "parking=underground (no open sky)"),
    ({"amenity": "parking", "access": "private"}, "access=private"),
    ({"amenity": "parking", "access": "customers"}, "access=customers"),
    ({"natural": "beach", "access": "no"}, "access=no"),
    ({"amenity": "parking", "access": "forestry"}, "access=forestry"),
    ({"amenity": "parking", "landuse": "military"}, "military"),
    ({"tourism": "viewpoint", "military": "range"}, "military"),
    ({"amenity": "parking", "access": "permit"}, None),  # permit is a label, not an exclude
])
def test_exclude_reason(tags, reason):
    assert rules.exclude_reason(tags) == reason


@pytest.mark.parametrize("tags, status, reason", [
    ({"amenity": "parking", "access": "yes"}, "public-parking-hours-unknown", "Public parking, hours unknown"),
    ({"amenity": "parking", "access": "public"}, "public-parking-hours-unknown", "Public parking, hours unknown"),
    ({"amenity": "parking", "access": "permissive"}, "public-parking-hours-unknown", "Public parking, hours unknown"),
    ({"amenity": "parking"}, "unknown", "Parking, access not mapped"),
    ({"amenity": "parking", "access": "destination"}, "unknown", "Parking, access=destination"),
    ({"tourism": "viewpoint"}, "unknown", "Viewpoint, access not mapped"),
    ({"natural": "beach"}, "unknown", "Beach, access not mapped"),
    ({"leisure": "slipway"}, "unknown", "Boat launch, access not mapped"),
    ({"tourism": "picnic_site"}, "unknown", "Picnic site, access not mapped"),
    ({"highway": "rest_area"}, "unknown", "Rest area, access not mapped"),
    ({"natural": "beach", "access": "yes"}, "unknown", "Beach, access=yes"),
])
def test_public_parking_needs_an_explicit_public_access_tag(tags, status, reason):
    assert rules.access_label(tags, []) == {"status": status, "likelyClosed": False, "reason": reason}


def test_provincial_park_is_likely_closed_but_never_claims_hours():
    lab = rules.access_label({"amenity": "parking"}, [rules.PROVINCIAL_PARK])
    assert lab == {"status": "check-park-rules", "likelyClosed": True,
                   "reason": "Inside a provincial park — check this park's night rules"}


def test_conservation_area_label():
    lab = rules.access_label({"natural": "beach"}, [rules.CONSERVATION_AREA, rules.PROTECTED_AREA])
    assert lab["status"] == "check-park-rules" and lab["likelyClosed"]
    assert lab["reason"].startswith("Conservation area: posted hours apply, often dawn–dusk")


def test_other_protected_area_is_not_called_closed():
    lab = rules.access_label({"amenity": "parking"}, [rules.NATIONAL_PARK, rules.PROTECTED_AREA])
    assert lab == {"status": "check-park-rules", "likelyClosed": False,
                   "reason": "Inside a national park or site — check this park's night rules"}


def test_most_cautious_finding_wins_and_all_are_listed():
    lab = rules.access_label({"amenity": "parking", "access": "permit", "opening_hours": "08:00-22:00"}, [rules.PROVINCIAL_PARK])
    assert lab["status"] == "posted-hours-closed-at-night"
    assert lab["likelyClosed"]
    assert "08:00-22:00" in lab["reason"] and "provincial park" in lab["reason"] and "permit" in lab["reason"]


def test_permit():
    lab = rules.access_label({"amenity": "parking", "access": "permit"}, [])
    assert lab == {"status": "permit-required", "likelyClosed": False, "reason": "Mapped as permit only (access=permit)"}


@pytest.mark.parametrize("oh, closed", [
    ("24/7", False), (" 24/7 ", False), ("", False),
    ("06:00-23:00", True), ("06:00-00:00", True), ("Mo-Su 05:00-21:00", True), ("Mo-Su 06:00-23:30", True),
    ("sunrise-sunset", True), ("dawn-dusk", True), ("07:00-21:00", True),
    ("Mo-Su 00:00-24:00", True),  # effectively 24/7, but there is no parser: anything but "24/7" counts
    ('24/7 "except snow removal"', True),
])
def test_opening_hours_anything_but_24_7_may_close(oh, closed):
    lab = rules.access_label({"amenity": "parking", "access": "yes", "opening_hours": oh}, [])
    assert (lab["status"] == "posted-hours-closed-at-night") is closed
    assert lab["likelyClosed"] is closed
    if closed:
        assert lab["reason"] == f"Mapped hours: {oh.strip()} — may be closed at night"


def test_opening_hours_reason_is_truncated():
    oh = "Mo-Fr 06:00-22:00; Sa 07:00-22:00; Su 08:00-20:00; PH off; Dec 25 off; Jan 01 off"
    reason = rules.access_label({"amenity": "parking", "opening_hours": oh}, [])["reason"]
    assert reason.startswith("Mapped hours: Mo-Fr 06:00-22:00;") and reason.endswith("… — may be closed at night")
    assert len(reason) < len(oh) + 30


def test_merged_label_is_never_upgraded():
    public = rules.access_label({"amenity": "parking", "access": "yes"}, [])
    park = rules.access_label({"natural": "beach"}, [rules.PROVINCIAL_PARK])
    merged = rules.most_cautious([public, park])
    assert merged["status"] == "check-park-rules" and merged["likelyClosed"]
    assert "Public parking" not in merged["reason"]
    assert rules.most_cautious([public, rules.access_label({"tourism": "viewpoint"}, [])])["status"] == "unknown"


def test_label_rank_puts_likely_closed_and_permit_last():
    ranks = {name: rules.label_rank(rules.access_label(tags, kinds)) for name, tags, kinds in [
        ("public", {"amenity": "parking", "access": "yes"}, []),
        ("unknown", {"tourism": "viewpoint"}, []),
        ("national", {"amenity": "parking"}, [rules.NATIONAL_PARK]),
        ("permit", {"amenity": "parking", "access": "permit"}, []),
        ("provincial", {"amenity": "parking"}, [rules.PROVINCIAL_PARK]),
        ("hours", {"amenity": "parking", "opening_hours": "dawn-dusk"}, []),
    ]}
    assert ranks["public"] < ranks["unknown"] < ranks["national"] < ranks["permit"] < ranks["provincial"] == ranks["hours"]
    assert rules.label_rank({"status": "verified-night-access", "likelyClosed": False}) == 0


@pytest.mark.parametrize("name, designation, kind", [
    ("Algonquin Provincial Park", "Provincial Park", rules.PROVINCIAL_PARK),
    ("Scanlon Creek Conservation Area", "Conservation Area", rules.CONSERVATION_AREA),
    ("Waterdown Woods Natural Area", "Conservation Area", rules.CONSERVATION_AREA),
    ("Lake Superior National Marine Conservation Area", "National Marine Conservation Area", rules.NATIONAL_PARK),
    ("Bruce Peninsula National Park of Canada", "National Park", rules.NATIONAL_PARK),
    ("Kawartha Highlands", "Conservation Reserve", rules.PROTECTED_AREA),
])
def test_classify_protected(name, designation, kind):
    assert rules.classify_protected(name, designation) == kind


def test_merged_reason_drops_the_unknown_line_when_a_park_applies():
    unknown = rules.access_label({"tourism": "viewpoint"}, [])
    park = rules.access_label({"amenity": "parking"}, [rules.PROVINCIAL_PARK])
    assert rules.most_cautious([unknown, park])["reason"] == "Inside a provincial park — check this park's night rules"


def test_merged_unknowns_list_each_reason_once():
    lot = rules.access_label({"amenity": "parking"}, [])
    view = rules.access_label({"tourism": "viewpoint"}, [])
    public = rules.access_label({"amenity": "parking", "access": "yes"}, [])
    assert rules.most_cautious([public, lot, view, lot]) == {
        "status": "unknown", "likelyClosed": False, "reason": "Parking, access not mapped; Viewpoint, access not mapped"}


@pytest.mark.parametrize("tags, ok", [
    ({"amenity": "parking", "access": "yes"}, True),
    ({"amenity": "parking"}, False),  # untagged lot: candidate only, never a pipeline site's marker
    ({"amenity": "parking", "access": "destination"}, False),
    ({"tourism": "viewpoint"}, True),
    ({"natural": "beach"}, True),
    ({"leisure": "slipway"}, True),
    ({"tourism": "picnic_site"}, True),
    ({"highway": "rest_area"}, True),
])
def test_pipeline_marker_ok(tags, ok):
    assert rules.pipeline_marker_ok(rules.kind_of(tags), rules.access_label(tags, [])) is ok


@pytest.mark.parametrize("tags, kinds", [
    ({"tourism": "viewpoint", "access": "permit"}, []),
    ({"natural": "beach"}, [rules.PROVINCIAL_PARK]),
    ({"leisure": "slipway"}, [rules.CONSERVATION_AREA]),
    ({"amenity": "parking", "access": "yes", "opening_hours": "06:00-23:00"}, []),
])
def test_pipeline_marker_never_likely_closed_or_permit(tags, kinds):
    assert rules.pipeline_marker_ok(rules.kind_of(tags), rules.access_label(tags, kinds)) is False
