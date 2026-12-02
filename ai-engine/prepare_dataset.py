import argparse, hashlib, json
from pathlib import Path

def prepare(records):
    seen = set()
    for row in records:
        if row.get("training_permission") != "verified" or not row.get("rights_evidence"):
            continue
        if not all(isinstance(row.get(k), str) and row[k].strip() for k in ("document_id", "source", "instruction", "input", "output")):
            continue
        digest = hashlib.sha256((row["input"]+"\0"+row["output"]).encode()).hexdigest()
        if digest in seen:
            continue
        seen.add(digest)
        bucket = int(hashlib.sha256(row["document_id"].encode()).hexdigest(), 16) % 100
        split = "test" if bucket < 10 else "validation" if bucket < 20 else "train"
        yield split, row

def main():
    p = argparse.ArgumentParser()
    p.add_argument("source", type=Path)
    p.add_argument("destination", type=Path)
    a = p.parse_args()
    a.destination.mkdir(parents=True, exist_ok=True)
    groups = {"train": [], "validation": [], "test": []}
    for split, row in prepare(json.loads(line) for line in a.source.read_text(encoding="utf-8").splitlines() if line.strip()):
        groups[split].append(row)
    for split, rows in groups.items():
        (a.destination / (split+".jsonl")).write_text("".join(json.dumps(r, ensure_ascii=False)+"\n" for r in rows), encoding="utf-8")
    print(json.dumps({k:len(v) for k,v in groups.items()}))

if __name__ == "__main__":
    main()
