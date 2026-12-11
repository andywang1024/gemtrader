"""Imports the player avatars into public/art/avatars as 00.webp .. 09.webp.

Usage (Pillow required):
  python packages/viewer/scripts/import_avatars.py <dir with avatar-0.png .. avatar-9.png>

The source portraits are square busts; the crop keeps the face centred so the viewer can show
them as small circles.
"""

import sys
from pathlib import Path

from PIL import Image

OUT = Path(__file__).resolve().parent.parent / "public" / "art" / "avatars"
COUNT = 10
SIZE = 256
# Fractions of the source square: a little tighter than the full bust, biased upwards to the face.
CROP = (0.1, 0.02, 0.9, 0.82)


def main() -> None:
    if len(sys.argv) != 2:
        sys.exit(__doc__)
    src = Path(sys.argv[1])
    sources = [src / f"avatar-{i}.png" for i in range(COUNT)]
    missing = [p.name for p in sources if not p.exists()]
    if missing:
        sys.exit(f"missing: {', '.join(missing)}")
    OUT.mkdir(parents=True, exist_ok=True)
    for i, path in enumerate(sources):
        image = Image.open(path).convert("RGB")
        w, h = image.size
        box = (round(CROP[0] * w), round(CROP[1] * h), round(CROP[2] * w), round(CROP[3] * h))
        image.crop(box).resize((SIZE, SIZE), Image.LANCZOS).save(OUT / f"{i:02d}.webp", quality=82, method=6)
    print(f"wrote {COUNT} avatars to {OUT}")


if __name__ == "__main__":
    main()
