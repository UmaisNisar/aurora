import pytest

from ids import assign_ids, order_sites


def test_existing_ids_kept_and_new_ones_continue_after_retired():
    reg = {"ids": {"way/1": "on-0001", "node/2": "on-0002"}, "retired": ["on-0007"]}
    new, out = assign_ids(reg, ["node/2", "way/9", "way/1", "relation/5"])
    assert out == {"node/2": "on-0002", "way/9": "on-0008", "way/1": "on-0001", "relation/5": "on-0009"}
    assert reg == {"ids": {"way/1": "on-0001", "node/2": "on-0002"}, "retired": ["on-0007"]}  # input untouched


def test_append_only_across_rebuilds():
    reg1, out1 = assign_ids({"ids": {}, "retired": []}, ["way/1", "way/2", "way/3"])
    reg2, out2 = assign_ids(reg1, ["way/3", "way/4", "way/1"])
    assert out2 == {"way/3": out1["way/3"], "way/4": "on-0004", "way/1": out1["way/1"]}
    assert reg2["ids"]["way/2"] == "on-0002"  # kept, though way/2 is no longer a site
    assert assign_ids(reg1, ["way/3", "way/4", "way/1"]) == (reg2, out2)  # same inputs, same ids


def test_rejects_a_registry_with_duplicate_ids():
    with pytest.raises(ValueError):
        assign_ids({"ids": {"way/1": "on-0001", "way/2": "on-0001"}}, ["way/3"])


def test_dropped_id_never_reused_its_slot_may_be_taken_and_no_other_site_moves():
    # last build: seeds on-0001/on-0002, pipeline sites way/10 -> on-0003, way/11 -> on-0004, way/12 -> on-0005
    reg, out = assign_ids({"ids": {"node/1": "on-0001", "node/2": "on-0002"}, "retired": []},
                          ["node/1", "node/2", "way/10", "way/11", "way/12"])
    prev_order = [out[k] for k in ["node/1", "node/2", "way/10", "way/11", "way/12"]]
    # this build: way/11 is no longer picked; way/20 is new and sits right where way/11 was
    reg2, out2 = assign_ids(reg, ["node/1", "node/2", "way/10", "way/20", "way/12"])
    assert out2["way/20"] == "on-0006"  # a new id, never on-0004
    assert "on-0004" not in out2.values() and reg2["ids"]["way/11"] == "on-0004"
    order, shifted, reused = order_sites(prev_order, list(out2.values()))
    assert order == ["on-0001", "on-0002", "on-0003", "on-0006", "on-0005"]
    assert reused == [{"slot": 3, "was": "on-0004", "now": "on-0006"}]
    assert shifted == []
    assert all(order.index(i) == prev_order.index(i) for i in order if i in prev_order)
    # dropping the newest site (the highest id) must not free that id either
    reg3, out3 = assign_ids(reg, ["node/1", "node/2", "way/10", "way/11", "way/21"])
    assert out3["way/21"] == "on-0006" and reg3["ids"]["way/12"] == "on-0005"


def test_order_appends_new_sites_and_reports_shifts_when_a_slot_stays_empty():
    assert order_sites(["a", "b"], ["b", "a", "c"]) == (["a", "b", "c"], [], [])
    assert order_sites(["a", "b", "c"], ["a", "c"]) == (["a", "c"], ["c"], [])
    assert order_sites([], ["x", "y"]) == (["x", "y"], [], [])
    with pytest.raises(ValueError):
        order_sites([], [str(i) for i in range(94)])
