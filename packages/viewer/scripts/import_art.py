"""Imports a card-art pack into public/art, keyed by engine card and noble ids.

Usage (Pillow required, e.g. the training venv):
  training/.venv/Scripts/python packages/viewer/scripts/import_art.py <art_pack_dir>

The pack must contain 卡牌编号与数值对照.csv plus the PNGs it names. Every CSV row is matched
to a card or noble in packages/engine/src/data.ts by its tier, points, bonus and cost (or a
noble's requirement), so the pack's own numbering does not matter. Nothing is written unless all 100
rows match, so a card image can never be attached to the wrong card.
"""

import csv
import json
import re
import sys
from pathlib import Path

from PIL import Image

VIEWER = Path(__file__).resolve().parent.parent
DATA_TS = VIEWER.parent / "engine" / "src" / "data.ts"
OUT = VIEWER / "public" / "art"
GEM_ZH = {"钻石": 0, "蓝宝石": 1, "祖母绿": 2, "红宝石": 3, "缟玛瑙": 4}
BONUS_ZH = {"diamond": "钻石", "sapphire": "蓝宝石", "emerald": "祖母绿", "ruby": "红宝石", "onyx": "缟玛瑙"}
CARD_SIZE = (360, 540)
NOBLE_SIZE = (360, 360)


def engine_data():
    src = DATA_TS.read_text(encoding="utf-8")
    cards = [
        (int(t), b, int(p), [int(x) for x in cost.split(", ")])
        for t, b, p, cost in re.findall(r'\[(\d), "(\w+)", (\d), ([\d, ]+)\]', src)
    ]
    nobles = [(name, [int(x) for x in req.split(", ")]) for name, req in re.findall(r'\["([^"]+)", ([\d, ]+)\]', src)]
    if len(cards) != 90 or len(nobles) != 10:
        sys.exit(f"could not parse data.ts: {len(cards)} cards, {len(nobles)} nobles")
    return cards, nobles


def parse_gems(text):
    gems = [0] * 5
    for name, n in re.findall(r"(钻石|蓝宝石|祖母绿|红宝石|缟玛瑙)(\d+)", text):
        gems[GEM_ZH[name]] += int(n)
    return gems


def main():
    pack = Path(sys.argv[1])
    cards, nobles = engine_data()
    rows = list(csv.DictReader(open(pack / "卡牌编号与数值对照.csv", encoding="utf-8-sig")))
    errors, plan = [], {"card": {}, "noble": {}}
    # Rows are matched to engine ids by content (tier, bonus, points and cost; or a noble's
    # requirement), never by the pack's own numbering, which need not follow data.ts order.
    card_ids = {(t, BONUS_ZH[b], p, tuple(c)): i for i, (t, b, p, c) in enumerate(cards)}
    noble_ids = {tuple(req): i for i, (_, req) in enumerate(nobles)}
    if len(card_ids) != 90 or len(noble_ids) != 10:
        sys.exit("engine data has duplicate cards or nobles; content matching would be ambiguous")
    for r in rows:
        kind = "card" if r["类型"] == "发展卡" else "noble"
        gems = tuple(parse_gems(r["费用或要求"]))
        if kind == "card":
            key = (int(r["等级"]), r["产出"], int(r["分数"]), gems)
            i = card_ids.get(key)
        else:
            key = (int(r["分数"]), gems)
            i = noble_ids.get(gems) if key[0] == 3 else None
        if i is None:
            errors.append(f"{kind} {r['文件名']}: CSV {key} matches no engine {kind}")
            continue
        if not (pack / r["文件名"]).is_file():
            errors.append(f"{kind} {i}: missing {r['文件名']}")
        if i in plan[kind]:
            errors.append(f"{kind} {i}: listed twice")
        plan[kind][i] = r
    for kind, total in (("card", 90), ("noble", 10)):
        missing = sorted(set(range(total)) - set(plan[kind]))
        if missing:
            errors.append(f"{kind} ids without art: {missing}")
    if errors:
        sys.exit("art pack does not match the engine data:\n" + "\n".join(errors))

    manifest = {"cards": {}, "nobles": {}}
    for kind, folder, size, key in (("card", "cards", CARD_SIZE, "cards"), ("noble", "nobles", NOBLE_SIZE, "nobles")):
        (OUT / folder).mkdir(parents=True, exist_ok=True)
        for i, r in sorted(plan[kind].items()):
            name = f"{i:03d}.webp" if kind == "card" else f"{i:02d}.webp"
            with Image.open(pack / r["文件名"]) as im:
                im.convert("RGB").resize(size, Image.LANCZOS).save(OUT / folder / name, "WEBP", quality=82, method=6)
            manifest[key][str(i)] = {"file": f"{folder}/{name}", "source": r["文件名"], "title": r["中国风名称"]}
    (OUT / "manifest.json").write_text(json.dumps(manifest, ensure_ascii=False, indent="\t") + "\n", encoding="utf-8")
    print(f"wrote {len(plan['card'])} cards and {len(plan['noble'])} nobles to {OUT}")


if __name__ == "__main__":
    main()
