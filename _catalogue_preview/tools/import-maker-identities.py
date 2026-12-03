"""Prepare a supplied maker identity CSV for the unpublished catalogue."""

import argparse
import csv
import json
import re
import runpy
from collections import Counter, defaultdict
from pathlib import Path
from urllib.parse import urlsplit

ROOT = Path(__file__).resolve().parent.parent
READ_ON = "2026-12-02"
EVIDENCE = f"read from the maker's page on {READ_ON}, not yet human-reviewed"
MAKER_HOSTS = {
    "christopher ward": {"christopherward.com", "www.christopherward.com"},
    "direnzo": {"direnzowatches.com", "www.direnzowatches.com"},
    "grand seiko": {"grand-seiko.com", "www.grand-seiko.com"},
    "seiko": {"seikousa.com", "www.seikousa.com", "www.seikowatches.com"},
    "tissot": {"tissotwatches.com", "www.tissotwatches.com"},
}
SEIKO_COLLECTIONS = {"astron", "essentials", "field", "presage", "prospex", "seiko 5 sports", "5 sports"}
helpers = runpy.run_path(str(Path(__file__).with_name("import-open-database.py")))
identity = helpers["identity"]
trim_name = helpers["trim_name"]

HEADERS = {
    "brand": {"brand", "maker", "manufacturer"},
    "name": {"name", "official_name", "model_name", "model"},
    "reference": {"reference", "reference_number", "model_number", "ref"},
    "url": {"source_url"},
    "date": {"date_checked", "read_on"},
}


def model_name(maker, name, reference, nicknames):
    if identity(maker) == "seiko":
        start = reference + " ("
        if name.startswith(start) and name.endswith(")"):
            collection = name[len(start):-1].split(",", 1)[0].strip()
            return collection if identity(collection) in SEIKO_COLLECTIONS else reference
    if name.lower().startswith(maker.lower() + " "):
        name = name[len(maker) + 1:]
    return trim_name(name, nicknames)


def import_identities(path):
    canonical, _, nicknames = helpers["seed_identities"]()
    snapshot = defaultdict(dict)
    counts = Counter()
    with path.open(encoding="utf-8-sig", newline="") as infile:
        reader = csv.DictReader(infile)
        fields = {}
        for field, accepted in HEADERS.items():
            choices = [
                header for header in reader.fieldnames or ()
                if re.sub(r"[^a-z0-9]+", "_", header.strip().lower()) in accepted
            ]
            if len(choices) != 1:
                raise ValueError(f"Expected one {field} column")
            fields[field] = choices[0]
        for row in reader:
            counts["source_rows"] += 1
            maker, raw_name, reference, url, date = ((row[fields[k]] or "").strip() for k in HEADERS)
            address = urlsplit(url)
            if (date != READ_ON or address.scheme != "https" or
                    address.netloc.lower() not in MAKER_HOSTS.get(identity(maker), ())):
                counts["held_source_rows"] += 1
                continue
            name = model_name(maker, raw_name, reference, nicknames)
            if (
                not maker or not name or not reference or helpers["MISSING"].fullmatch(reference)
                or nicknames.search(reference) or any(
                    helpers["CONTROL"].search(text) or helpers["WEB_ADDRESS"].search(text)
                    for text in (maker, name, reference)
                )
            ):
                counts["held_rows"] += 1
                continue
            counts["names_trimmed"] += name != raw_name
            brand = canonical.setdefault(identity(maker), maker)
            ref = identity(reference)
            if ref in snapshot[brand]:
                counts["duplicate_rows"] += 1
                counts["conflicting_names"] += snapshot[brand][ref][1] != name
                continue
            snapshot[brand][ref] = ["", name, reference, []]
    brands = {
        maker: sorted(rows.values(), key=lambda row: (identity(row[1]), identity(row[2])))
        for maker, rows in sorted(snapshot.items(), key=lambda item: identity(item[0]))
    }
    counts["distinct_identities"] = sum(len(rows) for rows in brands.values())
    return {"evidence": EVIDENCE, "reviewer": None, "brands": brands}, dict(counts)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("csv", type=Path)
    parser.add_argument("--output", type=Path, default=ROOT / "maker_identities.json")
    args = parser.parse_args()
    data, counts = import_identities(args.csv)
    brands = data.pop("brands")
    with args.output.open("w", encoding="utf-8") as output:
        output.write(json.dumps(data, ensure_ascii=False)[:-1] + ',\n"brands": {\n')
        for index, (brand, rows) in enumerate(brands.items()):
            if index:
                output.write(",\n")
            output.write(json.dumps(brand, ensure_ascii=False) + ": [\n")
            output.write(",\n".join(json.dumps(row, ensure_ascii=False) for row in rows))
            output.write("\n]")
        output.write("\n}}\n")
    print(json.dumps(counts, sort_keys=True))


if __name__ == "__main__":
    main()
