#!/usr/bin/env python3
"""Build data/adhkar.json from documented, MIT-licensed datasets.

Sources (retrieved 2026-12-08; see README for licenses):
- Morning/evening: a 24-item list supplied by the user on 2026-12-08,
  stored in data/adhkar.json. This script preserves those two categories
  exactly as they are and never overwrites them.
- After prayer / sleep / waking / travel / home / selected duas:
  fitrahive/dua-dhikr (MIT) https://github.com/fitrahive/dua-dhikr
  Arabic text + source reference per item; repeat counts are parsed
  from the dataset's own "notes" field ("Read Nx"), defaulting to 1
  where the dataset gives no count.

Apart from preserving the user-supplied morning/evening list, no religious
text, count, or reference is authored here; this script only selects,
renames categories, and reshapes fields.
"""
import json
import re
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent

FITRA = "https://raw.githubusercontent.com/fitrahive/dua-dhikr/main/data/dua-dhikr/{}/en.json"


def fetch_json(url):
    with urllib.request.urlopen(url, timeout=60) as res:
        return json.loads(res.read().decode("utf-8"))



def fitra_items(items, indexes, prefix):
    out = []
    for i in indexes:
        item = items[i]
        match = re.search(r"Read\s+(\d+)x", item.get("notes") or "")
        reference = (item.get("source") or "").strip()
        if reference.lower() == "none":
            reference = ""
        out.append({
            "id": f"{prefix}-{i + 1}",
            "text": item["arabic"].strip(),
            "repeat": int(match.group(1)) if match else 1,
            "reference": reference or "مجموعة fitrahive/dua-dhikr (أذكار موثقة المصدر)",
        })
    return out


def main():
    existing = json.loads((ROOT / "data" / "adhkar.json").read_text(encoding="utf-8"))
    preserved = {c["id"]: c for c in existing["categories"]
                 if c["id"] in ("morning", "evening")}
    if set(preserved) != {"morning", "evening"}:
        raise SystemExit("data/adhkar.json must contain the user morning/evening lists")
    after_salah = fetch_json(FITRA.format("dhikr-after-salah"))
    daily = fetch_json(FITRA.format("daily-dua"))
    selected = fetch_json(FITRA.format("selected-dua"))

    categories = [
        preserved["morning"],
        preserved["evening"],
        {"id": "after-prayer", "name": "أذكار بعد الصلاة",
         "items": fitra_items(after_salah, range(len(after_salah)), "after-prayer")},
        # daily-dua indexes: 0 sleeping, 1 waking, 12-15 home, 16-18+21 travel
        {"id": "sleep", "name": "أذكار النوم",
         "items": fitra_items(daily, [0], "sleep")},
        {"id": "waking", "name": "أذكار الاستيقاظ",
         "items": fitra_items(daily, [1], "waking")},
        {"id": "travel", "name": "أدعية السفر",
         "items": fitra_items(daily, [16, 17, 18, 21], "travel")},
        {"id": "home", "name": "دخول المنزل والخروج منه",
         "items": fitra_items(daily, [12, 13, 14, 15], "home")},
        {"id": "duas", "name": "أدعية من القرآن والسنة",
         "items": fitra_items(selected, range(len(selected)), "duas")
                  + fitra_items(daily, [26, 27, 28, 29, 30, 34, 35, 37], "duas-daily")},
    ]

    data = {
        "source": existing.get("source", ""),
        "retrieved": "2026-12-08",
        "categories": categories,
    }
    out_path = ROOT / "data" / "adhkar.json"
    out_path.write_text(json.dumps(data, ensure_ascii=False, indent=1), encoding="utf-8")
    for cat in categories:
        print(cat["id"], len(cat["items"]))
    print("written", out_path, out_path.stat().st_size, "bytes")


if __name__ == "__main__":
    main()
