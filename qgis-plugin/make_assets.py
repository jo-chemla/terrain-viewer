"""The pictures and the catalog snapshot the Terrain Viewer plugin carries in
iconem_terrain_viewer/assets/, so the panel shows ramp and matcap previews and the
modes tree without asking anything at runtime (and with no tile service at
all, for the Python backend):

- colorramps.png + colorramps.json: every color ramp of the app
  (lib/color-ramps.ts) as a 96x12 strip, one under the other, drawn by the
  tile service's /colorramps/{id}.png (the app's own ramp code).
- colorramp_stops.json: the same ramps' stops (value, colour), which the
  Python backend colours its tiles with (live/ramps.py).
- matcaps.png + matcaps.json: every matcap of the app (lib/matcap-textures.ts:
  its two pictures from public/, Potree's from GitHub), 48x48 each, in a
  column.
- catalog.json: the panel tree of /processes?expand=true (each mode's
  forms, settings, defaults; as service.mode_of_process reads it), the ramp
  ids and names, every parameter name the modes take, and /terrain-sources (id,
  name, type, address, zoom, bounds, key), trimmed.

Needs a running tile service (cd tile-server && pnpm start, or the desktop
app's) and Pillow:

    python make_assets.py [http://localhost:3400]
    python make_assets.py --sources-only [http://localhost:3400]   # catalog.json's sources alone

Run it when the app's ramps, matcaps, modes or sources change, then commit
iconem_terrain_viewer/assets/."""
import io
import json
import os
import re
import sys
import urllib.request


HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
OUT = os.path.join(HERE, "iconem_terrain_viewer", "assets")
sys.path.insert(0, HERE)

RAMP_W, RAMP_H = 96, 12
MATCAP = 48
UA = {"User-Agent": "terrain-viewer-make-assets"}


def get(url):
    with urllib.request.urlopen(urllib.request.Request(url, headers=UA), timeout=60) as r:
        return r.read()


def get_json(url):
    return json.loads(get(url).decode("utf-8"))


def clean_enum(values):
    """The generator once left `live" as const` in an inline literal."""
    return [str(v).split('"')[0].strip() for v in values]


def mode_of_process(p):
    """service.mode_of_process without QGIS (the same fields)."""
    settings = []
    for key, spec in (p.get("inputs") or {}).items():
        if spec.get("x-tv-role") != "setting":
            continue
        schema = spec.get("schema") or {}
        s = {"key": spec.get("x-tv-url-param", key), "type": spec.get("x-tv-type") or schema.get("type", "string")}
        if schema.get("enum"):
            s["enum"] = clean_enum(schema["enum"])
        for k in ("default", "minimum", "maximum"):
            if k in schema:
                s[k] = schema[k]
        if spec.get("description") and spec["description"] != "--":
            s["note"] = spec["description"][:240]
        settings.append(s)
    mode = {"id": p["id"], "name": p.get("title", p["id"]), "form": p.get("x-tv-form", "raster"),
            "shading": p.get("x-tv-shading", False), "vector": p.get("x-tv-vector", False),
            "switches": p.get("x-tv-switches", {}), "settings": settings}
    if p.get("x-tv-opacity-key"):
        mode["opacityKey"] = p["x-tv-opacity-key"]
        op = (p.get("inputs") or {}).get(p["x-tv-opacity-key"], {}).get("schema", {})
        if "default" in op:
            mode["opacityDefault"] = op["default"]
    if p.get("x-tv-values"):
        mode["values"] = p["x-tv-values"]
    return mode


def tree_of(groups, modes):
    out = []
    for g in groups:
        node = {k: g[k] for k in ("group",) if g.get(k)}
        if g.get("groups"):
            node["groups"] = tree_of(g["groups"], modes)
        if g.get("items"):
            node["items"] = [modes[i] for i in g["items"] if i in modes]
        out.append(node)
    return out


# `engine` and `why`: whether a tile service draws the source without a
# browser (the packaged one has none), which the panel greys sources by.
SOURCE_KEEP = ("id", "name", "type", "section", "url", "address", "tileSize", "nodataFloor", "maxzoom", "bounds", "key",
               "resolutionM", "engine", "why")


def terrain_sources(base):
    return [{k: s[k] for k in SOURCE_KEEP if k in s} for s in get_json(f"{base}/terrain-sources").get("sources", [])]


def catalog(base):
    listing = get_json(f"{base}/processes?expand=true")
    modes = {p["id"]: mode_of_process(p) for p in listing.get("processes", [])}
    inputs = sorted({spec.get("x-tv-url-param", k) for p in listing.get("processes", []) for k, spec in (p.get("inputs") or {}).items()})
    ramps = get_json(f"{base}/colorramps").get("colorramps", [])
    sources = terrain_sources(base)
    return {"tree": tree_of(listing.get("x-tv-groups", []), modes), "inputs": inputs,
            "colorramps": [{"id": r["id"], "name": r.get("name", r["id"])} for r in ramps], "sources": sources}, ramps


def ramp_sprite(base, ramps):
    from PIL import Image
    sheet = Image.new("RGBA", (RAMP_W, RAMP_H * len(ramps)), (0, 0, 0, 0))
    ids = []
    for i, r in enumerate(ramps):
        rid = r["id"]
        img = Image.open(io.BytesIO(get(f"{base}/colorramps/{urllib.request.quote(rid)}.png?width={RAMP_W}&height={RAMP_H}"))).convert("RGBA")
        if img.size != (RAMP_W, RAMP_H):
            img = img.resize((RAMP_W, RAMP_H))
        sheet.paste(img, (0, i * RAMP_H))
        ids.append(rid)
    sheet.save(os.path.join(OUT, "colorramps.png"), optimize=True)
    with open(os.path.join(OUT, "colorramps.json"), "w", encoding="utf-8") as f:
        json.dump({"width": RAMP_W, "height": RAMP_H, "ids": ids}, f, indent=0)
    return len(ids)


def css_rgba(c):
    """#rrggbb, rgb(r, g, b) or rgba(r, g, b, a) -> "#rrggbbaa" (the only
    forms the app's ramps use; anything else raises)."""
    s = str(c).strip()
    m = re.fullmatch(r"#([0-9a-fA-F]{6})", s)
    if m:
        return "#" + m.group(1).lower() + "ff"
    m = re.fullmatch(r"rgba?\(([^)]*)\)", s)
    if not m:
        raise ValueError(f"unexpected ramp colour {c!r}")
    parts = [p for p in re.split(r"[\s,/]+", m.group(1)) if p]
    r, g, b = (int(round(float(p))) for p in parts[:3])
    a = 1.0 if len(parts) < 4 else (float(parts[3][:-1]) / 100 if parts[3].endswith("%") else float(parts[3]))
    return "#%02x%02x%02x%02x" % (r, g, b, int(round(a * 255)))


def ramp_stops(base, ramps):
    """colorramp_stops.json: every ramp's stops (/colorramps/{id}: the app's
    `interpolate` expression, lib/color-ramps.ts colorRampsFlat), as
    [value, colour] pairs, the colour as the app writes it (#rrggbb,
    rgb(), rgba(): aspect's shift reads only the last two, as the app's),
    for the Python backend's colour tiles (live/ramps.py evaluates them as
    the tile service does)."""
    out = {}
    for r in ramps:
        expr = get_json(f"{base}/colorramps/{urllib.request.quote(r['id'])}")["colors"]
        if expr[:3] != ["interpolate", ["linear"], ["elevation"]]:
            raise ValueError(f"{r['id']}: not a linear interpolate expression")
        for i in range(4, len(expr), 2):
            css_rgba(expr[i])  # a form live/ramps.py reads, or this raises
        out[r["id"]] = [[expr[i], expr[i + 1].replace(" ", "")] for i in range(3, len(expr) - 1, 2)]
    with open(os.path.join(OUT, "colorramp_stops.json"), "w", encoding="utf-8") as f:
        json.dump({"ramps": out}, f, separators=(",", ":"))
    return len(out)


def matcap_sprite():
    from PIL import Image
    ts = open(os.path.join(ROOT, "lib", "matcap-textures.ts"), encoding="utf-8").read()
    base = re.search(r'const BASE_URL = "([^"]+)"', ts).group(1)
    normal = re.search(r'const NORMAL_SPHERE_MATCAP_URL = "([^"]+)"', ts).group(1)
    entries = []
    for m in re.finditer(r'\{ id: "([^"]+)", name: "([^"]+)", url: (NORMAL_SPHERE_MATCAP_URL|"[^"]+"|`[^`]+`) \}', ts):
        tid, name, url = m.groups()
        url = url.strip()
        if url == "NORMAL_SPHERE_MATCAP_URL":
            url = normal
        url = url.strip('"`').replace("${BASE_URL}", base)
        entries.append((tid, name, url))
    sheet = Image.new("RGB", (MATCAP, MATCAP * len(entries)), (0, 0, 0))
    for i, (tid, name, url) in enumerate(entries):
        data = open(os.path.join(ROOT, "public", url.lstrip("/")), "rb").read() if url.startswith("/") else get(url)
        img = Image.open(io.BytesIO(data)).convert("RGB").resize((MATCAP, MATCAP), Image.LANCZOS)
        sheet.paste(img, (0, i * MATCAP))
    sheet.save(os.path.join(OUT, "matcaps.png"), optimize=True)
    default = re.search(r'DEFAULT_MATCAP_ID = "([^"]+)"', ts).group(1)
    with open(os.path.join(OUT, "matcaps.json"), "w", encoding="utf-8") as f:
        json.dump({"size": MATCAP, "default": default, "items": [{"id": t, "name": n} for t, n, _ in entries]}, f, indent=0)
    return len(entries)


def main():
    args = [a for a in sys.argv[1:] if not a.startswith("--")]
    base = (args[0] if args else "http://localhost:3400").rstrip("/")
    os.makedirs(OUT, exist_ok=True)
    if "--sources-only" in sys.argv:
        # Only the sources of catalog.json, its tree and the pictures kept
        # (no Pillow needed): when the app's Library changed and nothing else.
        path = os.path.join(OUT, "catalog.json")
        with open(path, encoding="utf-8") as f:
            cat = json.load(f)
        cat["sources"] = terrain_sources(base)
        with open(path, "w", encoding="utf-8") as f:
            json.dump(cat, f, separators=(",", ":"))
        print(f"{len(cat['sources'])} sources")
        return
    cat, ramps = catalog(base)
    with open(os.path.join(OUT, "catalog.json"), "w", encoding="utf-8") as f:
        json.dump(cat, f, separators=(",", ":"))
    n_ramps = ramp_sprite(base, ramps)
    ramp_stops(base, ramps)
    n_matcaps = matcap_sprite()
    for name in sorted(os.listdir(OUT)):
        print(f"{name:18} {os.path.getsize(os.path.join(OUT, name)) / 1024:7.1f} KB")
    print(f"{n_ramps} ramps, {n_matcaps} matcaps, {sum(1 for _ in walk(cat['tree']))} modes, {len(cat['sources'])} sources")


def walk(groups):
    for g in groups:
        yield from walk(g.get("groups", []))
        yield from g.get("items", [])


if __name__ == "__main__":
    main()
