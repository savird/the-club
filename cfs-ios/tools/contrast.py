"""Checks that the driver app's words can be read in both themes. Reads the colors from Theme.swift.
    python3 cfs-ios/tools/contrast.py"""
import pathlib
import re
import sys

src = (pathlib.Path(__file__).parent.parent / "ClubDriver/Theme.swift").read_text()
C = {n: (int(l, 16), int(d, 16)) for n, l, d in re.findall(r"let (\w+) = dynamic\(light: 0x(\w+), dark: 0x(\w+)\)", src)}
C |= {n: (int(h, 16),) * 2 for n, h in re.findall(r"let (\w+) = Color\(hex: 0x(\w+)\)", src)}
C["white"] = (0xFFFFFF, 0xFFFFFF)


def light(h: int) -> float:
    v = [(h >> s & 255) / 255 for s in (16, 8, 0)]
    r, g, b = (x / 12.92 if x <= 0.04045 else ((x + 0.055) / 1.055) ** 2.4 for x in v)
    return 0.2126 * r + 0.7152 * g + 0.0722 * b


def ratio(a: int, b: int) -> float:
    x, y = sorted((light(a), light(b)), reverse=True)
    return (x + 0.05) / (y + 0.05)


NEED = [(w, bg, 7.0 if bg == "canvas" else 4.5) for bg in ("canvas", "plate") for w in ("ink", "muted", "faint")]
NEED += [(w, bg, 4.5) for bg in ("canvas", "plate") for w in ("copper", "sage", "clay")]
NEED += [("white", f, 4.5) for f in ("copperFill", "copperDeep", "sageFill", "clayFill")] + [("canvas", "ink", 7.0)]
bad = 0
for word, on, need in NEED:
    for i, theme in enumerate(("light", "dark")):
        r = ratio(C[word][i], C[on][i])
        bad += r < need
        print(f"{'ok  ' if r >= need else 'FAIL'} {theme:5} {word} on {on}: {r:.1f} (needs {need})")
sys.exit(bool(bad))
