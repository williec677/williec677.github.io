"""Build the local identity snapshot from the pinned Timepiecepedia CSV."""

import argparse
import csv
import hashlib
import json
import re
import unicodedata
from collections import Counter, defaultdict
from pathlib import Path


ROOT = Path(__file__).resolve().parent.parent
COMMIT = "d37b781c12475cee5dc9a4f270037204590c1575"
SOURCE = f"https://raw.githubusercontent.com/timepiecepedia/timepiecepedia-data/{COMMIT}/references.csv"
SHA256 = "b4b7a1e8852a28e7ed2a39217c7179173f5d758b518d1b36b47f78b9dfb0eddb"
FLAG = "open database, not yet checked against the maker"
GAPS = ("Casio", "Seiko", "Grand Seiko", "Christopher Ward", "Citizen", "Bulova", "Mermont", "Direnzo")
AKA = re.compile(r"\s*\(aka:\s*([^()]*)\)\s*$", re.I)
MISSING = re.compile(r"^(?:n/?a|none|unknown|undefined|no reference|[-–—?]+)$", re.I)
DASH = re.compile(r"\s+[-–—]\s+|[–—]")
MATERIAL = re.compile(
    r"\s+(?:stainless steel|(?:(?:white|pink|rose|yellow|red|sedna|moonshine|everose)\s+gold)"
    r"|gold(?=\s*/)|steel|titanium|platinum|bronze|ceramic|carbon fiber|silver plated)(?=\s|/|$)", re.I
)
UNIT = re.compile(r"\d+(?:[.,]\d+)?\s*(?:mm|bar|atm)", re.I)
SPEC_TEXT = re.compile(
    r"(?<!\w)(?:gold[\s-]+plated|two[\s-]+tone|mother[\s-]+of[\s-]+pearl|pvd|rolesor|"
    r"tantalum|dlc|ros[ée]gold|rotgold|gelbgold|wei(?:ß|ss)gold|edelstahl|stahl|platin|titane|nacre|"
    r"stainless[\s-]+steel|(?:white|pink|rose|yellow|red|sedna|moonshine|everose|honey|gr[ae]y)[\s-]+gold|"
    r"steel|gold|titanium|platinum|bronze|ceramic|carbon[\s-]+fiber|silver[\s-]+plated|"
    + UNIT.pattern + r")(?!\w)", re.I
)
SIZE_TAIL = re.compile(r"\s+\d{2}(?:[.,]\d+)?$")
WEB_ADDRESS = re.compile(r"(?:https?://|www\.)", re.I)
CONTROL = re.compile(r"[\x00-\x1f\x7f]")
COLUMNS = ("brand", "family", "reference", "name")


def identity(value):
    return unicodedata.normalize("NFC", " ".join(value.split())).casefold()


def reference_parts(value):
    alias = AKA.search(value)
    return (value[:alias.start()].strip(), alias[1].split(",")) if alias else (value, [])


def allowed_aliases(reference, values, nicknames):
    distinct = {identity(reference)}
    aliases = []
    for value in values:
        value = (value[0] if isinstance(value, list) else value).strip()
        key = identity(value)
        if (not value or len(value) > 93 or key in distinct or MISSING.fullmatch(value)
                or CONTROL.search(value) or WEB_ADDRESS.search(value)):
            continue
        distinct.add(key)
        aliases.append([value] if nicknames.search(value) else value)
        if len(aliases) == 4:
            break
    return aliases


def seed_identities():
    brands = {}
    references = defaultdict(set)
    nicknames = set()
    for path in sorted((ROOT / "brands").glob("*.json")):
        batch = json.loads(path.read_text())
        brand = batch["maker"]
        brands[identity(brand)] = brand
        for entry in batch["entries"]:
            for config in [entry, *entry["configurations"]]:
                for field in ("reference_number", "maker_product_code"):
                    value = config.get(field, {}).get("value")
                    if value:
                        references[brand].add(identity(value))
                for alias in config.get("aliases", []):
                    nicknames.add(alias["value"])
    labels = "|".join(re.escape(label) for label in sorted(nicknames, key=lambda x: (-len(x), x)))
    return brands, references, re.compile(r"(?<!\w)(?:" + labels + r")(?!\w)", re.I)


def trim_name(value, nicknames):
    # The source name can combine a model label and a slash separated specification.
    stem, separator, _ = value.partition(" / ")
    material = MATERIAL.search(stem)
    stem = stem[:material.start()] if material else stem
    unit = re.search(r"\s+(?:" + UNIT.pattern + r")(?=\s|/|$)", stem, re.I)
    stem = stem[:unit.start()] if unit else stem
    if material or separator:
        stem = SIZE_TAIL.sub("", stem)
    stem = SPEC_TEXT.sub(" ", stem)
    stem = nicknames.sub("", stem)
    stem = re.sub(r"\(\s*\)", "", stem)
    stem = " ".join(DASH.sub(" ", stem).split()).strip(" ,/\"'-")
    return "" if stem.casefold() in {"sapphire", "acrylic"} else stem


def overlaps_seed(brand, reference, aliases, reservations):
    keys = {identity(value) for value in (reference, *aliases) if isinstance(value, str)}
    if keys.intersection(reservations):
        return True
    if brand == "Rolex":
        return any(re.sub(r"^m?(.*)-\d{4}$", r"\1", key) in reservations for key in keys)
    return False


def import_rows(path):
    with path.open("rb") as snapshot:
        digest = hashlib.file_digest(snapshot, "sha256").hexdigest()
    if digest != SHA256:
        raise ValueError("The CSV does not match the pinned snapshot")
    with path.open(encoding="utf-8-sig", newline="") as source:
        rows = [tuple(row[key].strip() for key in COLUMNS) for row in csv.DictReader(source)]

    known_brands, reserved, nicknames = seed_identities()
    spellings = Counter(brand for brand, _, _, _ in rows)
    variants = defaultdict(Counter)
    for brand, count in spellings.items():
        variants[identity(brand)][brand] = count
    canonical = {key: known_brands.get(key, counts.most_common(1)[0][0]) for key, counts in variants.items()}
    canonical.update({identity(brand): brand for brand in GAPS})
    names = sorted(set(canonical.values()), key=str.casefold)
    counts = {brand: Counter() for brand in names}
    database = {brand: {} for brand in names}
    seen = defaultdict(set)
    for brand, family, expression, source_name in rows:
        maker = canonical[identity(brand)]
        count = counts[maker]
        count["source"] += 1
        reference, variants = reference_parts(expression)
        key = identity(reference)
        if key in seen[maker]:
            count["duplicate"] += 1
        seen[maker].add(key)
        if not reference or MISSING.fullmatch(reference):
            count["empty" if not reference else "placeholder"] += 1
            continue
        if not source_name:
            count["blank_name"] += 1
            continue
        name = trim_name(source_name, nicknames)
        if not name or nicknames.search(reference) or DASH.search(reference) or any(
            WEB_ADDRESS.search(value) or CONTROL.search(value) for value in (family, name, reference)
        ):
            count["held_name"] += 1
            continue
        if name != source_name:
            count["trimmed"] += 1
        aliases = allowed_aliases(reference, variants, nicknames)
        if overlaps_seed(maker, reference, aliases, reserved[maker]):
            count["seed"] += 1
            continue
        if key in database[maker]:
            previous = database[maker][key]
            if (family, name) != tuple(previous[:2]):
                count["conflicts"] += 1
            previous[3] = allowed_aliases(previous[2], previous[3] + aliases, nicknames)
        else:
            database[maker][key] = [DASH.sub(" ", nicknames.sub("", family)).strip(), name, reference, aliases]
    return rows, spellings, counts, {
        brand: sorted(records.values(), key=lambda record: (identity(record[1]), identity(record[2])))
        for brand, records in database.items()
    }


def write_snapshot(database):
    with (ROOT / "open_database" / "catalogue.json").open("w", encoding="utf-8") as output:
        output.write(json.dumps({"evidence": FLAG, "reviewer": None}, ensure_ascii=False)[:-1] + ',\n"brands": {\n')
        for index, (brand, rows) in enumerate(database.items()):
            if index:
                output.write(",\n")
            output.write(json.dumps(brand, ensure_ascii=False) + ": [")
            output.write(",\n".join(json.dumps(record, ensure_ascii=False, separators=(",", ":")) for record in rows))
            output.write("]")
        output.write("\n}}\n")


def write_report(rows, spellings, counts, database):
    metrics = ("source", "duplicate", "empty", "placeholder", "blank_name", "held_name", "trimmed", "seed", "conflicts")
    totals = sum(counts.values(), Counter())
    total = sum(map(len, database.values()))
    empty_brands = [brand for brand, identities in database.items() if not identities]
    leftovers = sum(bool(SPEC_TEXT.search(name)) for identities in database.values()
                    for _, name, _, _ in identities)
    lines = [
        "# Timepiecepedia identity review", "",
        f"Snapshot {COMMIT}. The CSV contains {len(rows):,} rows and {len(spellings)} brand spellings. "
        f"Case normalization gives {len(database) - sum(name not in spellings for name in GAPS)} source brands. "
        f"The preview includes {total:,} imported identities.", "",
        f"[Source CSV]({SOURCE}) · [CC0 1.0 license](https://github.com/timepiecepedia/timepiecepedia-data/blob/{COMMIT}/LICENSE)", "",
        "Only the brand, family, reference and name columns are read. A suffix introduced by a slash, listed "
        "material or explicit unit is removed from compound names. Known collector nicknames are excluded from identity labels. "
        "The remaining names are source labels and still need maker review. Blank names, unusable identity text, and "
        "missing or placeholder references are held. The original seeds and review records take priority on overlap.", "",
        f"The display name audit found {leftovers:,} names with a targeted specification term remaining. "
        "The audit covers material and finish terms, slash suffix terms, and measurements with explicit units.", "",
        f"The open index supplies {len(database) - len(empty_brands)} brands with identities. "
        "The dropdown also includes brands with eligible original preview records.", "",
        "Brands without open identities are " + ", ".join(empty_brands) + ".", "",
        "Duplicate counts are extra rows after the first appearance of a case normalized brand and primary reference. "
        "Punctuation in the reference is preserved. For usable conflicts the first eligible source name is retained and "
        "up to four distinct aliases are kept. Known collector nicknames in the source alias field stay inactive. "
        "Quality counts can overlap.", "",
        "## Needs maker-page read", ""
    ]
    for brand in GAPS:
        lines.append(f"- {brand} has {counts[brand]['source']:,} source rows and {len(database[brand]):,} imported identities.")
    lines += [
        "", "## Counts by brand", "",
        "| Brand | Source rows | Imported | Duplicate refs | Empty refs | Placeholder refs | Blank names | Other held names | Names trimmed | Seed overlaps | Conflicting labels |",
        "| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |",
    ]
    for brand, count in counts.items():
        values = [count[key] for key in metrics]
        values.insert(1, len(database[brand]))
        lines.append("| " + brand.replace("|", r"\|") + " | " + " | ".join(f"{value:,}" for value in values) + " |")
    values = [totals[key] for key in metrics]
    values.insert(1, total)
    lines.append("| Total | " + " | ".join(f"{value:,}" for value in values) + " |")
    (ROOT / "reports" / "open-database.md").write_text("\n".join(lines) + "\n", encoding="utf-8")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("csv_file", type=Path)
    args = parser.parse_args()
    rows, spellings, counts, database = import_rows(args.csv_file)
    write_snapshot(database)
    write_report(rows, spellings, counts, database)


if __name__ == "__main__":
    main()
