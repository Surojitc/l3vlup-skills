"""Check the printed D&A rows against the SEC's monthly statement files.

    python3 scripts/check_printed_d_and_a.py 2026_12.zip [--file data/printed-d-and-a.auto.json]

The daily job reads a filing's rendered page. This reads the same filings from
the SEC's own data set, published monthly, and compares every row whose latest
filing is in it. It writes nothing: a difference turns the run red, and the
row is corrected by a person. Exit 1 on any difference, or if no row could be
compared at all, which means the file's layout has changed.
"""
import csv, io, json, sys, zipfile

csv.field_size_limit(10**9)


def rows(archive, name):
    member = next(n for n in archive.namelist() if n.rsplit('.', 1)[0] == name)
    handle = io.TextIOWrapper(archive.open(member), 'utf-8', errors='replace')
    head = handle.readline().rstrip('\r\n').split('\t')
    for line in handle:
        yield dict(zip(head, line.rstrip('\r\n').split('\t')))


def noughts(value):
    digits = str(int(abs(value)))
    return len(digits) - len(digits.rstrip('0'))


def compare(doc, archive):
    want = {}
    for cik, row in doc['printed'].items():
        start, end, value, _form, _filed, accession = max(row['periods'], key=lambda p: p[1])
        months = round(((int(end[:4]) - int(start[:4])) * 12 + int(end[5:7]) - int(start[5:7]) + (int(end[8:]) - int(start[8:]) + 1) / 30.44))
        if round(months) % 3:
            continue  # A four-month report (FedEx): the files count whole quarters only.
        want[accession] = dict(name=row['name'], end=end, value=value, quarters=round(months / 3), currency=row['currency'],
                               lines=[{t.split('_', 1)[1] for t, _ in line} for line in row['read']['annual' if months >= 11 else 'interim']], seen={})
    for r in rows(archive, 'num'):
        w = want.get(r['adsh'])
        at = next((i for i, tags in enumerate(w['lines']) if r['tag'] in tags), None) if w else None
        if at is None or r['uom'] != w['currency'] or not r['value'] or r.get('coreg') or r.get('segments'):
            continue
        if r.get('dimh', '0x00000000') not in ('', '0x00000000') or int(r['qtrs']) != w['quarters'] or r['ddate'][:6] != w['end'].replace('-', '')[:6]:
            continue
        # A note repeats a figure rounded; the exact one has the fewest noughts.
        value = float(r['value'])
        if at not in w['seen'] or noughts(value) < noughts(w['seen'][at]):
            w['seen'][at] = value
    found = [w for w in want.values() if len(w['seen']) == len(w['lines'])]
    wrong = [w for w in found if abs(sum(w['seen'].values()) - w['value']) > max(1.0, abs(w['value']) * 1e-6)]
    return found, wrong


if __name__ == '__main__':
    path = sys.argv[sys.argv.index('--file') + 1] if '--file' in sys.argv else 'data/printed-d-and-a.auto.json'
    with open(path, encoding='utf-8') as f, zipfile.ZipFile(sys.argv[1]) as archive:
        found, wrong = compare(json.load(f), archive)
    print(f'{len(found)} rows compared, {len(wrong)} differ')
    for w in wrong:
        print(f"::error title=Printed D&A differs::{w['name']} to {w['end']}: {w['value']} held, {sum(w['seen'].values())} in the SEC's file")
    sys.exit(1 if wrong or not found else 0)
