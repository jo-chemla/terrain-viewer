// The kernels as WebGL 2 fragment shaders: one fragment a pixel of the tile,
// one float out (the measure, not a colour). The arithmetic is that of
// ./reference.ts, line for line; the indices of `u_p` are those of P in
// ./jobs.ts.
//
// Rows: the grids are uploaded as stored (row 0 = north) and a fragment's row
// is gl_FragCoord.y. The render and readPixels are both bottom-up, which
// cancels: the values read back are row by row from the north (the same
// trick as the app's packages/maplibre-dem-modes/src/gpu/normals.ts).
import { P, PARAM_COUNT, WINDOW_TENSOR as T, type GpuKernel } from "./jobs.ts"

export const VERTEX_GLSL = `#version 300 es
void main() {
  // One triangle that covers the target, from the vertex index alone.
  vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}
`

const COMMON = `#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;
precision highp sampler2DArray;
uniform sampler2D u_grid;
uniform sampler2D u_aux;
uniform sampler2DArray u_levels;
uniform float u_p[${PARAM_COUNT}];
out vec4 o_value;

const float RAD_TO_DEG = 57.29577951308232;

float grid(int x, int y) { return texelFetch(u_grid, ivec2(x, y), 0).r; }
vec4 aux(int x, int y) { return texelFetch(u_aux, ivec2(x, y), 0); }

// Cephes atanf: the same angle on every GPU, within about 2e-7 radians.
float atanf(float x) {
  float a = abs(x);
  float y = 0.0;
  if (a > 2.414213562373095) { y = 1.5707963267948966; a = -1.0 / a; }
  else if (a > 0.4142135623730950) { y = 0.7853981633974483; a = (a - 1.0) / (a + 1.0); }
  float z = a * a;
  float p = (((0.0805374449538 * z - 0.138776856032) * z + 0.199777106478) * z - 0.333329491539) * z * a + a;
  float r = y + p;
  return x < 0.0 ? -r : r;
}

// The bilinear blend of (level - c) around a position of the level: a base
// coordinate (levelCoord, exact) plus an offset given as its whole part and
// its fraction, per axis (ox, oy). The cell and the weights come from the
// fractions alone and the differences are exact on Terrarium heights: the
// blend loses no bits to the size of the level nor to the height of the ground.
float bilinearDiff(int layer, float bx, vec2 ox, float by, vec2 oy, float c) {
  int maxX = int(u_p[${P.LEVEL_W}]) - 1, maxY = int(u_p[${P.LEVEL_H}]) - 1;
  float bxi = floor(bx), byi = floor(by);
  float sx = (bx - bxi) + ox.y, sy = (by - byi) + oy.y;
  float cx = floor(sx), cy = floor(sy);
  float fx = sx - cx, fy = sy - cy;
  int ix = int(bxi + ox.x + cx), iy = int(byi + oy.x + cy);
  int x0 = clamp(ix, 0, maxX), x1 = clamp(ix + 1, 0, maxX);
  int y0 = clamp(iy, 0, maxY), y1 = clamp(iy + 1, 0, maxY);
  float ux = 1.0 - fx, uy = 1.0 - fy;
  float a = (texelFetch(u_levels, ivec3(x0, y0, layer), 0).r - c) * ux * uy;
  float b = (texelFetch(u_levels, ivec3(x1, y0, layer), 0).r - c) * fx * uy;
  float d = (texelFetch(u_levels, ivec3(x0, y1, layer), 0).r - c) * ux * fy;
  float e = (texelFetch(u_levels, ivec3(x1, y1, layer), 0).r - c) * fx * fy;
  return a + b + d + e;
}

// Pixel i of the tile in a level's padded pixels (a coarse pixel j is the
// mean of the fine pixels centred at j + 0.5; plus 1 for the border).
float levelCoord(int base, int offset, int i) {
  return (u_p[base + offset] + float(i) + 0.5) / u_p[base] + 0.5;
}
`

const HORIZON = `${COMMON}
void main() {
  int row = int(gl_FragCoord.y), col = int(gl_FragCoord.x);
  int halo = int(u_p[${P.HALO}]), D = int(u_p[${P.DIRS}]), rings = int(u_p[${P.LEVELS}]);
  bool svf = u_p[${P.SVF}] > 0.5;
  float sgn = u_p[${P.SIGN}];
  int px = col + halo, py = row + halo;
  float c = grid(px, py);
  float sum = 0.0;
  for (int d = 0; d < D; d++) {
    float best = -3.0e38;
    int count = int(u_p[${P.COUNTS} + d]);
    for (int j = 0; j < count; j++) {
      vec4 ray = aux(j, d);
      best = max(best, (grid(px + int(ray.x), py + int(ray.y)) - c) * ray.z);
    }
    float t = best < -1.0e38 ? 0.0 : best;
    for (int r = 0; r < rings; r++) {
      int lb = ${P.LEVEL} + 4 * r;
      float ax = levelCoord(lb, 1, col), ay = levelCoord(lb, 2, row);
      float md = -3.0e38;
      for (int s = 0; s < 3; s++) {
        vec4 sub = aux(s, D + d);
        md = max(md, bilinearDiff(r, ax, sub.xy, ay, sub.zw, c) * sgn);
      }
      t = max(t, md / u_p[lb + 3]);
    }
    if (svf) { if (t > 0.0) sum += t / sqrt(1.0 + t * t); }
    else sum += atanf(t);
  }
  float value = svf ? (1.0 - sum / float(D)) * 100.0 : -(sum / float(D)) * RAD_TO_DEG;
  o_value = vec4(value, 0.0, 0.0, 1.0);
}
`

const LOCAL_DOMINANCE = `${COMMON}
void main() {
  int row = int(gl_FragCoord.y), col = int(gl_FragCoord.x);
  int D = int(u_p[${P.DIRS}]), count = int(u_p[${P.LEVELS}]);
  float c = grid(col, row);
  float sum = 0.0;
  for (int li = 0; li < count; li++) {
    int lb = ${P.LEVEL} + 4 * li;
    float pcx = levelCoord(lb, 1, col), pcy = levelCoord(lb, 2, row);
    for (int d = 0; d < D; d++) {
      vec4 dir = aux(d, 0);
      float diff = bilinearDiff(li, pcx, dir.xy, pcy, dir.zw, c);
      // The observer stands 1.6 m above the pixel.
      sum += atanf((1.6 - diff) * u_p[lb + 3]);
    }
  }
  o_value = vec4(sum / float(count * D) * RAD_TO_DEG, 0.0, 0.0, 1.0);
}
`

const LOCAL_RELIEF = `${COMMON}
void main() {
  int row = int(gl_FragCoord.y), col = int(gl_FragCoord.x);
  float gx = levelCoord(${P.LEVEL}, 1, col), gy = levelCoord(${P.LEVEL}, 2, row);
  o_value = vec4(-bilinearDiff(0, gx, vec2(0.0), gy, vec2(0.0), grid(col, row)), 0.0, 0.0, 1.0);
}
`

// The mound detector's first grid: the small smoothed ground minus the large
// one, both read as differences with a pixel of the small one.
const MOUND_LRM = `${COMMON}
void main() {
  int row = int(gl_FragCoord.y) - 1, col = int(gl_FragCoord.x) - 1;
  float sx = levelCoord(${P.LEVEL}, 1, col), sy = levelCoord(${P.LEVEL}, 2, row);
  float lx = levelCoord(${P.LEVEL + 4}, 1, col), ly = levelCoord(${P.LEVEL + 4}, 2, row);
  int maxX = int(u_p[${P.LEVEL_W}]) - 1, maxY = int(u_p[${P.LEVEL_H}]) - 1;
  float c = texelFetch(u_levels, ivec3(clamp(int(floor(sx)), 0, maxX), clamp(int(floor(sy)), 0, maxY), 0), 0).r;
  float s = bilinearDiff(0, sx, vec2(0.0), sy, vec2(0.0), c);
  float l = bilinearDiff(1, lx, vec2(0.0), ly, vec2(0.0), c);
  o_value = vec4(s - l, 0.0, 0.0, 1.0);
}
`

const SHADOW = `${COMMON}
void main() {
  int row = int(gl_FragCoord.y), col = int(gl_FragCoord.x);
  int halo = int(u_p[${P.HALO}]), J = int(u_p[${P.STEPS}]), last = int(u_p[${P.GRID_W}]) - 1;
  bool rowMajor = u_p[${P.ROW_MAJOR}] > 0.5;
  int sa = int(u_p[${P.MAJOR_SIGN}]);
  float b = u_p[${P.MINOR_STEP}], drop = u_p[${P.DROP}], top = u_p[${P.TOP}];
  float h = grid(col + halo, row + halo);
  int major = halo + (rowMajor ? row : col), minor = halo + (rowMajor ? col : row);
  float shadow = 0.0;
  for (int k = 1; k <= J; k++) {
    float line = h + float(k) * drop;
    // Nothing is higher than the line to the sun from here on.
    if (line >= top) break;
    float s = float(minor) + b * float(k);
    float s0 = floor(s);
    float w = s - s0;
    int m0 = clamp(int(s0), 0, last), m1 = clamp(int(s0) + 1, 0, last);
    int mj = major + sa * k;
    float h0 = rowMajor ? grid(m0, mj) : grid(mj, m0);
    float h1 = rowMajor ? grid(m1, mj) : grid(mj, m1);
    if (h0 + (h1 - h0) * w > line) { shadow = 1.0; break; }
  }
  o_value = vec4(shadow, 0.0, 0.0, 1.0);
}
`

// One pixel and its neighbours: the measures of WINDOW_MEASURES (./jobs.ts),
// by their place in that list. Every height is read as its difference with
// the centre pixel, which is exact on Terrarium heights: the measure then
// works on small numbers and loses nothing to the height of the ground.
const WINDOW = `${COMMON}
const float PI = 3.141592653589793;
const float HALF_PI = 1.5707963267948966;

// The angle of (x, y), from atanf of a ratio at most 1: no overflow, and
// exactly 0, a quarter or half a turn on the axes.
float atan2f(float y, float x) {
  float ax = abs(x), ay = abs(y);
  float hi = max(ax, ay);
  if (hi == 0.0) return 0.0;
  float a = atanf(min(ax, ay) / hi);
  if (ay > ax) a = HALF_PI - a;
  if (x < 0.0) a = PI - a;
  return y < 0.0 ? -a : a;
}

float tensorValue(int m, float xx, float yy, float xy) {
  float trace = xx + yy;
  if (trace < 1.0e-9) return 0.0;
  if (m == ${T}) return (xx * yy - xy * xy) / trace * 1.5625;
  float dif = xx - yy;
  if (m == ${T + 1}) {
    float disc = sqrt(dif * dif + 4.0 * xy * xy);
    float lmax = (trace + disc) * 0.5, lmin = (trace - disc) * 0.5;
    return lmax > 1.0e-12 ? lmin / lmax * 100.0 : 0.0;
  }
  float compass = 180.0 - 0.5 * atan2f(2.0 * xy, dif) * RAD_TO_DEG;
  return compass >= 180.0 ? compass - 180.0 : compass;
}

void main() {
  int row = int(gl_FragCoord.y), col = int(gl_FragCoord.x);
  int halo = int(u_p[${P.HALO}]), m = int(u_p[${P.MEASURE}]);
  float inv = u_p[${P.INV_RES}];
  int px = col + halo, py = row + halo;
  float c = grid(px, py);
  float v = 0.0;
  if (m >= ${T}) {
    // The structure tensor: the Horn gradient of the nine cells around the
    // pixel, from the 5 x 5 heights around it.
    float e[25];
    for (int j = 0; j < 25; j++) e[j] = grid(px + j % 5 - 2, py + j / 5 - 2) - c;
    float xx = 0.0, yy = 0.0, xy = 0.0;
    for (int dr = 0; dr < 3; dr++) {
      for (int dc = 0; dc < 3; dc++) {
        int o = dr * 5 + dc;
        float gx = ((e[o] - e[o + 2]) + 2.0 * (e[o + 5] - e[o + 7]) + (e[o + 10] - e[o + 12])) * inv;
        float gy = ((e[o + 10] - e[o]) + 2.0 * (e[o + 11] - e[o + 1]) + (e[o + 12] - e[o + 2])) * inv;
        xx += gx * gx; yy += gy * gy; xy += gx * gy;
      }
    }
    v = tensorValue(m, xx / 9.0, yy / 9.0, xy / 9.0);
  } else {
    // 0 1 2 / 3 4 5 / 6 7 8, the centre is 4 (GDAL's order).
    float d0 = grid(px - 1, py - 1) - c, d1 = grid(px, py - 1) - c, d2 = grid(px + 1, py - 1) - c;
    float d3 = grid(px - 1, py) - c, d5 = grid(px + 1, py) - c;
    float d6 = grid(px - 1, py + 1) - c, d7 = grid(px, py + 1) - c, d8 = grid(px + 1, py + 1) - c;
    if (m <= 1) {
      // Horn: west minus east, south minus north, times 8.
      float gx = ((d0 - d2) + 2.0 * (d3 - d5) + (d6 - d8)) * inv;
      float gy = ((d6 - d0) + 2.0 * (d7 - d1) + (d8 - d2)) * inv;
      if (m == 0) v = atanf(sqrt(gx * gx + gy * gy) * 0.125) * RAD_TO_DEG;
      else { v = atan2f(gx, gy) * RAD_TO_DEG; if (v < 0.0) v += 360.0; }
    } else if (m == 2) {
      v = 0.0 - (d0 + d1 + d2 + d3 + d5 + d6 + d7 + d8) * 0.125;
    } else if (m == 3) {
      v = sqrt(d0 * d0 + d1 * d1 + d2 * d2 + d3 * d3 + d5 * d5 + d6 * d6 + d7 * d7 + d8 * d8);
    } else if (m == 4) {
      float hi = max(max(max(d0, d1), max(d2, d3)), max(max(d5, d6), max(d7, d8)));
      float lo = min(min(min(d0, d1), min(d2, d3)), min(min(d5, d6), min(d7, d8)));
      v = max(hi, 0.0) - min(lo, 0.0);
    } else if (m == 5) {
      v = (d1 + d3 + d5 + d7) * inv * inv * 100.0;
    } else if (m == 10) {
      // The shape index has no unit: from the second differences as they are.
      float tr = (d5 + d3) + (d7 + d1), df = (d5 + d3) - (d7 + d1), s = ((d2 - d0) + (d6 - d8)) * 0.25;
      v = 0.0 - 0.6366197723675814 * atan2f(tr, sqrt(df * df + 4.0 * s * s));
    } else {
      // Zevenbergen and Thorne's derivatives.
      float inv2 = inv * inv;
      float p = (d5 - d3) * inv * 0.5, q = (d7 - d1) * inv * 0.5;
      float r = (d5 + d3) * inv2, t = (d7 + d1) * inv2, s = ((d2 - d0) + (d6 - d8)) * inv2 * 0.25;
      float g = p * p + q * q;
      if (m == 6) { if (g >= 1.0e-12) v = 100.0 * (r * p * p + 2.0 * s * p * q + t * q * q) / (g * (1.0 + g) * sqrt(1.0 + g)); }
      else if (m == 7) { if (g >= 1.0e-12) v = 100.0 * (r * q * q - 2.0 * s * p * q + t * p * p) / (g * sqrt(g)); }
      else if (m == 8) v = (r * t - s * s) * 10000.0;
      else v = 50.0 * sqrt((r + t) * (r + t) + (r - t) * (r - t) + 4.0 * s * s);
    }
  }
  o_value = vec4(v, 0.0, 0.0, 1.0);
}
`

export const FRAGMENT_GLSL: Record<GpuKernel, string> = {
  horizon: HORIZON,
  localDominance: LOCAL_DOMINANCE,
  localRelief: LOCAL_RELIEF,
  shadow: SHADOW,
  window: WINDOW,
  moundLrm: MOUND_LRM,
}
