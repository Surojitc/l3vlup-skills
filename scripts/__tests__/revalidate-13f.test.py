#!/usr/bin/env python3
"""
What the 13F publication hook asks the site to regenerate, offline.

    python3 scripts/__tests__/revalidate-13f.test.py

- an unchanged file sends nothing;
- a new quarter is named, and then managers are not (the quarter covers them);
- a manager is named when its latest filing changed or it joined the roster;
- past the site's cap the call asks for everything;
- the signature is the site's scheme: v1= and HMAC-SHA256 of "<ts>.<body>".

No network.
"""

from __future__ import annotations

import hashlib
import hmac
import importlib.util
import pathlib
import sys

ROOT = pathlib.Path(__file__).resolve().parents[2]
spec = importlib.util.spec_from_file_location('revalidate_13f', ROOT / 'scripts' / 'revalidate_13f.py')
R = importlib.util.module_from_spec(spec)
spec.loader.exec_module(R)

passed = failed = 0


def eq(name, got, want):
    global passed, failed
    ok = got == want
    print(f"{'PASS' if ok else 'FAIL'}  {name}" + ('' if ok else f'\n        got  {got!r}\n        want {want!r}'))
    if ok:
        passed += 1
    else:
        failed += 1


def mgr(slug, quarter='2026Q3', acc='a', filed='2026-11-10'):
    return {'slug': slug, 'history': [{'quarter': quarter, 'accession': acc, 'filed': filed}]}


BEFORE = {'generatedAt': '2026-12-07T20:44:26Z', 'quarters': ['2026Q3', '2026Q2'], 'managers': [mgr('a-fund'), mgr('b-fund')]}

eq('unchanged file: nothing', R.plan(BEFORE, dict(BEFORE)), None)
eq('restamped only: roster refresh', R.plan(BEFORE, {**BEFORE, 'generatedAt': '2026-12-19T06:00:00Z'}), {'generatedAt': '2026-12-19T06:00:00Z'})
eq('an amended filing names its manager', R.plan(BEFORE, {**BEFORE, 'generatedAt': 'g2', 'managers': [mgr('a-fund', acc='b'), mgr('b-fund')]}), {'generatedAt': 'g2', 'managers': ['a-fund']})
eq('a new manager is named', R.plan(BEFORE, {**BEFORE, 'generatedAt': 'g2', 'managers': [mgr('a-fund'), mgr('b-fund'), mgr('c-fund')]}), {'generatedAt': 'g2', 'managers': ['c-fund']})
eq('a new quarter is named and covers the managers', R.plan(BEFORE, {'generatedAt': 'g3', 'quarters': ['2026Q4', '2026Q3', '2026Q2'], 'managers': [mgr('a-fund', '2026Q4', 'x')]}), {'generatedAt': 'g3', 'quarters': ['2026Q4']})
many = [mgr(f'm{i}') for i in range(R.MAX_MANAGERS + 1)]
eq('past the cap: everything', R.plan(BEFORE, {**BEFORE, 'generatedAt': 'g4', 'managers': many}), {'generatedAt': 'g4', 'all': True})
eq('no previous file: everyone is new', R.plan(None, {'generatedAt': 'g5', 'quarters': [], 'managers': [mgr('a-fund')]}), {'generatedAt': 'g5', 'managers': ['a-fund']})
eq('a manager with no history is still compared', R.plan(BEFORE, {**BEFORE, 'generatedAt': 'g6', 'managers': [mgr('a-fund'), mgr('b-fund'), {'slug': 'd-fund'}]}), {'generatedAt': 'g6', 'managers': ['d-fund']})
want = 'v1=' + hmac.new(b's', b'123.{}', hashlib.sha256).hexdigest()
eq('signature scheme', R.sign('s', '123', '{}'), want)

print(f'\n{passed} passed, {failed} failed')
sys.exit(1 if failed else 0)
