import build
import config


def stop(**kw):
    m = {"id": "node/42", "lat": 45.1, "lon": -79.9, "waterN": 1.0, "parkingMapped": False, "kind": "viewpoint",
         "label": {"status": "unknown", "likelyClosed": False, "reason": "Viewpoint, access not mapped"}}
    return {**m, **kw}


def test_pipeline_site_never_claims_open_water_north():
    site = build.pipeline_site(stop(waterN=1.0), "on-0099", "Lookout", {config.MLAT_CURRENT: 54.0}, 0.3)
    assert site["openWaterNorth"] is False and site["horizonDeg"] == 5
    assert site["bortleEst"] is None


def test_pipeline_site_carries_its_label_source_and_flags():
    lab = {"status": "check-park-rules", "likelyClosed": True, "reason": "Inside a provincial park — check this park's night rules"}
    site = build.pipeline_site(stop(label=lab, parkingMapped=True), "on-0099", "Lookout", {config.MLAT_CURRENT: 54.0}, 0.3)
    assert site["access"]["status"] == "check-park-rules"
    assert site["access"]["note"] == "Inside a provincial park — check this park's night rules."
    assert site["access"]["checkedAt"] is None and site["access"]["parking"] == "mapped"
    assert site["sourceUrl"] == "https://www.openstreetmap.org/node/42"
    assert site["flags"] == ["pipeline", "likely-closed"]
    assert site["mlat"] == 54.0
