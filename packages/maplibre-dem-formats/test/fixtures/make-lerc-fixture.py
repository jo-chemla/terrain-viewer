# Writes tile.lerc, the fixture of the LERC tests: a 257 x 257 Float32 tile
# as an ArcGIS elevation service sends it (maximum error 0.1 m), with a
# masked corner. Needs Esri's encoder: pip install lerc numpy
#   python packages/maplibre-dem-formats/test/fixtures/make-lerc-fixture.py
import os
import numpy as np
import lerc

n = 257
y, x = np.mgrid[0:n, 0:n].astype(np.float32)
z = (1200 + 400 * np.sin(x * 0.045) * np.cos(y * 0.035) + 150 * np.sin(x * 0.155 + y * 0.115) + 12 * np.sin(x * 0.85) * np.sin(y * 0.65)).astype(np.float32)
valid = np.ones((n, n), dtype=np.uint8)
valid[180:, 200:] = 0
result, _, blob = lerc.encode(z, 1, True, valid, 0.1, 1)
assert result == 0, result
here = os.path.dirname(os.path.abspath(__file__))
with open(os.path.join(here, "tile.lerc"), "wb") as f:
    f.write(blob)
print("tile.lerc:", len(blob), "bytes")
