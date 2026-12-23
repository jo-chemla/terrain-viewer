// The kernels as WebGL 2 fragment shaders: one fragment a pixel of the tile,
// one float out (the measure, not a colour). The arithmetic is that of
// ./reference.ts, line for line; the indices of `u_p` are those of P in
// ./jobs.ts.
//
// Rows: the grids are uploaded as stored (row 0 = north) and a fragment's row
// is gl_FragCoord.y. The render and readPixels are both bottom-up, which
// cancels: the values read back are row by row from the north (the same
// trick as the app's packages/maplibre-dem-modes/src/gpu/normals.ts).
import { P, PARAM_COUNT, type GpuKernel } from "./jobs.ts"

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

export const FRAGMENT_GLSL: Record<GpuKernel, string> = {
  horizon: HORIZON,
  localDominance: LOCAL_DOMINANCE,
  localRelief: LOCAL_RELIEF,
  shadow: SHADOW,
}
