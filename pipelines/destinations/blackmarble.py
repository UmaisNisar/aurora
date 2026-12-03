"""Optional NASA Black Marble (VNP46A4, yearly) radiance sampling, behind `build.py --black-marble <dir>`.

VNP46A4 tiles are HDF5 files on the 10° x 10° MODIS-style linear lat/lon grid (h00v00 = 180°W, 90°N) with
2400 x 2400 cells of 15 arc-seconds. We read one layer (default AllAngle_Composite_Snow_Free) and sample the
mean radiance of the 3 x 3 cells around a point. Scale, offset and fill value come from the file's own
attributes; a file without them is refused rather than guessed.

This only measures upward radiance (nW·cm⁻²·sr⁻¹). It is not converted to a Bortle class here: that needs a
calibrated method, so bortleEst stays null whatever this step finds.
"""

import re
from pathlib import Path

import numpy as np

LAYER = "HDFEOS/GRIDS/VIIRS_Grid_DNB_2d/Data Fields/AllAngle_Composite_Snow_Free"
TILE_RE = re.compile(r"\.h(\d\d)v(\d\d)\.")
CELLS = 2400
CELL_DEG = 10 / CELLS


def tile_of(lat: float, lon: float) -> tuple[int, int]:
    return int((lon + 180) // 10), int((90 - lat) // 10)


class BlackMarble:
    def __init__(self, directory: str | Path, layer: str = LAYER):
        import h5py  # only needed when the step runs

        self.tiles: dict[tuple[int, int], np.ndarray] = {}
        self.files: list[str] = []
        for path in sorted(Path(directory).glob("*.h5")):
            m = TILE_RE.search(path.name)
            if not m:
                continue
            with h5py.File(path, "r") as f:
                ds = f[layer]
                attrs = {k: ds.attrs[k] for k in ("scale_factor", "add_offset", "_FillValue") if k in ds.attrs}
                if len(attrs) < 3:
                    raise ValueError(f"{path.name}: {layer} lacks scale_factor/add_offset/_FillValue")
                raw = ds[()]
                val = raw.astype(np.float64) * float(np.ravel(attrs["scale_factor"])[0]) + float(np.ravel(attrs["add_offset"])[0])
                val[raw == np.ravel(attrs["_FillValue"])[0]] = np.nan
            if val.shape != (CELLS, CELLS):
                raise ValueError(f"{path.name}: expected {CELLS}x{CELLS}, got {val.shape}")
            self.tiles[(int(m.group(1)), int(m.group(2)))] = val
            self.files.append(path.name)

    def radiance(self, lat: float, lon: float) -> float | None:
        """Mean radiance of the 3 x 3 cells around (lat, lon), 1 dp; None if no tile or no valid cell."""
        h, v = tile_of(lat, lon)
        grid = self.tiles.get((h, v))
        if grid is None:
            return None
        row = int((90 - 10 * v - lat) / CELL_DEG)
        col = int((lon - (-180 + 10 * h)) / CELL_DEG)
        window = grid[max(0, row - 1): row + 2, max(0, col - 1): col + 2]
        if np.all(np.isnan(window)):
            return None
        return round(float(np.nanmean(window)), 1)
