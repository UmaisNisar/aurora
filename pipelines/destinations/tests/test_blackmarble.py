import h5py
import numpy as np
import pytest

from blackmarble import CELL_DEG, CELLS, LAYER, BlackMarble, tile_of


def write_tile(path, values, attrs=True):
    with h5py.File(path, "w") as f:
        ds = f.create_dataset(LAYER, data=values)
        if attrs:
            ds.attrs["scale_factor"] = 0.1
            ds.attrs["add_offset"] = 0.0
            ds.attrs["_FillValue"] = np.uint16(65535)


def test_tile_of():
    assert tile_of(44.5, -79.5) == (10, 4)  # h10v04: 80-70°W, 50-40°N


def test_samples_scaled_3x3_mean_and_ignores_fill(tmp_path):
    raw = np.zeros((CELLS, CELLS), dtype=np.uint16)
    lat, lon = 44.5, -79.5
    row, col = int((50 - lat) / CELL_DEG), int((lon + 80) / CELL_DEG)
    raw[row - 1: row + 2, col - 1: col + 2] = 90  # 9.0 after scaling
    raw[row, col] = 180  # 18.0
    raw[row - 1, col - 1] = 65535  # fill: ignored
    write_tile(tmp_path / "VNP46A4.A2025001.h10v04.002.2026001000000.h5", raw)
    bm = BlackMarble(tmp_path)
    assert bm.radiance(lat, lon) == pytest.approx((7 * 9.0 + 18.0) / 8, abs=0.05)
    assert bm.radiance(44.5, -85.0) is None  # no tile there: nothing invented
    raw[:] = 65535
    write_tile(tmp_path / "VNP46A4.A2025001.h10v04.002.2026001000000.h5", raw)
    assert BlackMarble(tmp_path).radiance(lat, lon) is None


def test_refuses_a_file_without_scale_attributes(tmp_path):
    write_tile(tmp_path / "VNP46A4.A2025001.h10v04.002.x.h5", np.zeros((CELLS, CELLS), dtype=np.uint16), attrs=False)
    with pytest.raises(ValueError):
        BlackMarble(tmp_path)


def test_empty_directory_gives_no_values(tmp_path):
    assert BlackMarble(tmp_path).radiance(44.5, -79.5) is None
