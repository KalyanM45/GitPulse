"""Build app/data/places.tsv.gz, the place names app/services/places.py reads.

Needs three files from https://download.geonames.org/export/dump/ (GeoNames,
CC BY 4.0) in one folder: cities15000.zip, admin1CodesASCII.txt, countryInfo.txt.

    python scripts/build_places.py <folder>

Rows: kind (country, state, city), name, country code, state code, population, label.
"""

import gzip
import sys
import zipfile
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from app.services.places import DATA, norm  # noqa: E402

ALT_MIN = 100_000  # other names (Bangalore for Bengaluru) only for cities this large


def main(folder: Path) -> None:
    rows: dict[tuple, tuple[int, str]] = {}

    def add(kind, name, cc, state, pop, label=""):
        key = norm(name)
        if len(key) < (3 if key.isascii() else 2) or "\t" in label:
            return
        at = (kind, key, cc, state)
        if at not in rows or pop > rows[at][0]:
            rows[at] = (pop, label)

    for line in (folder / "countryInfo.txt").read_text("utf-8").splitlines():
        if line and line[0] != "#":
            p = line.split("\t")
            add("country", p[4], p[0], "", int(p[7] or 0), p[4])
    for line in (folder / "admin1CodesASCII.txt").read_text("utf-8").splitlines():
        code, name, ascii_name, _ = line.split("\t")
        cc, state = code.split(".", 1)
        for n in (name, ascii_name):
            add("state", n, cc, state, 0, name)
    with zipfile.ZipFile(folder / "cities15000.zip") as z:
        for line in z.read("cities15000.txt").decode("utf-8").splitlines():
            p = line.split("\t")
            pop = int(p[14] or 0)
            names = {p[1], p[2]}
            for n in names:
                add("city", n, p[8], p[10], pop)
            if pop >= ALT_MIN:
                for n in set(p[3].split(",")) - names:
                    if not (len(n) == 3 and n.isascii() and n.isupper()):  # airport codes (THE, CAN)
                        add("alt", n, p[8], p[10], pop)
    out = Path(DATA)
    out.parent.mkdir(exist_ok=True)
    text = "\n".join("\t".join(map(str, (*k, *v))) for k, v in sorted(rows.items()))
    out.write_bytes(gzip.compress(text.encode("utf-8"), 9, mtime=0))
    print(f"{len(rows):,} names, {out.stat().st_size / 1e6:.2f} MB")


if __name__ == "__main__":
    main(Path(sys.argv[1]))
