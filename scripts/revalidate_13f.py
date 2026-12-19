#!/usr/bin/env python3
"""
Tell l3vlup.com which 13F pages a publication changed.

    THIRTEENF_REVALIDATE_SECRET=... python3 scripts/revalidate_13f.py \
        --before before.json --after after.json [--dry-run]

Run by the `revalidate-13f` job in .github/workflows/collect.yml once the
data pull request has merged. `--before` and `--after` are data/funds.auto.json
at main's previous commit and at the merge. The site's 13F pages are cached
for a day; this call marks the ones that moved stale, so the next visit after
a filing shows it (l3vlup: app/api/revalidate/13f/route.ts,
lib/thirteenf-revalidation.ts, docs/thirteenf-revalidation-2026-12.md).

The body names what changed and nothing more:

- `generatedAt`: the stamp of the file just published, so the site can answer
  425 until its own read of the file has caught up;
- `quarters`: quarters in the new file that the old one did not have;
- `managers`: slugs whose latest filing (quarter, accession or filing date) is
  new, or who joined the roster;
- `all`: true only if more managers moved than the site takes in one call.

The request is signed, not bearer-authenticated: `v1=` and the hex
HMAC-SHA256 of "<unix seconds>.<body>" under THIRTEENF_REVALIDATE_SECRET,
refused by the site after five minutes or on a second use. The secret is read
from the environment and never printed; only the signature leaves.

Never fails the run: a missing secret, a refused call or a site that never
answers is printed and the one-day window carries the pages instead.
"""

from __future__ import annotations

import argparse
import hashlib
import hmac
import json
import os
import sys
import time
import urllib.error
import urllib.request

URL = 'https://www.l3vlup.com/api/revalidate/13f'
MAX_MANAGERS = 500  # lib/thirteenf-revalidation.ts MAX_MANAGERS
ATTEMPTS = 10
RETRY = {425, 502, 503, 504, 0}


def latest_key(manager: dict) -> tuple:
    """What identifies a manager's latest filing: the newest history row."""
    hist = manager.get('history') or []
    top = hist[0] if hist and isinstance(hist[0], dict) else {}
    return (top.get('quarter'), top.get('accession'), top.get('filed'))


def plan(before: dict | None, after: dict) -> dict | None:
    """The body to send, or None when the 13F file did not change."""
    before = before or {}
    if before.get('generatedAt') == after.get('generatedAt'):
        return None
    old_q = set(before.get('quarters') or [])
    quarters = sorted(q for q in (after.get('quarters') or []) if q not in old_q)[:8]
    old = {m.get('slug'): latest_key(m) for m in before.get('managers') or [] if isinstance(m, dict)}
    managers = sorted(
        m['slug'] for m in after.get('managers') or []
        if isinstance(m, dict) and isinstance(m.get('slug'), str) and old.get(m['slug']) != latest_key(m)
    )
    body: dict = {}
    if after.get('generatedAt'):
        body['generatedAt'] = after['generatedAt']
    if quarters:
        body['quarters'] = quarters
    if len(managers) > MAX_MANAGERS:
        body['all'] = True
    elif managers and not quarters:
        # A new quarter already regenerates every manager page by pattern.
        body['managers'] = managers
    return body


def sign(secret: str, ts: str, body: str) -> str:
    return 'v1=' + hmac.new(secret.encode(), f'{ts}.{body}'.encode(), hashlib.sha256).hexdigest()


def post(secret: str, body: str) -> tuple[int, str]:
    ts = str(int(time.time()))
    req = urllib.request.Request(URL, data=body.encode(), method='POST', headers={
        'content-type': 'application/json',
        'x-l3vlup-timestamp': ts,
        'x-l3vlup-signature': sign(secret, ts, body),
        'user-agent': 'l3vlup-skills collector',
    })
    try:
        with urllib.request.urlopen(req, timeout=90) as res:
            return res.status, res.read(600).decode('utf-8', 'replace')
    except urllib.error.HTTPError as e:
        return e.code, e.read(600).decode('utf-8', 'replace')
    except Exception as e:  # network: retried
        return 0, type(e).__name__


def read(path: str) -> dict | None:
    try:
        with open(path, encoding='utf-8') as f:
            data = json.load(f)
        return data if isinstance(data, dict) else None
    except (OSError, ValueError):
        return None


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument('--before', required=True)
    ap.add_argument('--after', required=True)
    ap.add_argument('--dry-run', action='store_true')
    args = ap.parse_args()

    after = read(args.after)
    if after is None:
        print('no readable funds.auto.json at the merge; nothing to send')
        return 0
    body = plan(read(args.before), after)
    if body is None:
        print('the 13F file did not change in this publication; nothing to send')
        return 0
    if args.dry_run:
        body['dryRun'] = True
    raw = json.dumps(body, separators=(',', ':'))
    print(f"generatedAt {body.get('generatedAt')}: quarters {body.get('quarters', [])}, "
          f"{len(body.get('managers', []))} managers, all={body.get('all', False)}")

    secret = os.environ.get('THIRTEENF_REVALIDATE_SECRET', '')
    if not secret:
        print('THIRTEENF_REVALIDATE_SECRET is not set; the one-day window covers it.')
        return 0
    for attempt in range(1, ATTEMPTS + 1):
        code, text = post(secret, raw)
        print(f'attempt {attempt}: the site answered HTTP {code}')
        print(text)  # counts and the feed stamp; no secret, no slug list
        if code == 200:
            print('::notice::13F pages marked for regeneration')
            return 0
        if code == 401:
            print("::error::THIRTEENF_REVALIDATE_SECRET here does not match the site's, or the runner's clock is off")
            return 0
        if code not in RETRY:
            print(f'::warning::unexpected response {code}; the one-day window will catch up')
            return 0
        time.sleep(60)
    print('::warning::the site did not take the call after ten attempts; the one-day window will catch up')
    return 0


if __name__ == '__main__':
    sys.exit(main())
