#!/usr/bin/env python3
"""Offline review checks. Never echo file contents, matching lines or credentials."""
import json
import os
import re
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
os.chdir(ROOT)
MANIFEST = 'harness/features.json'
FIELDS = {'id', 'title', 'gate', 'min_evidence', 'owner', 'status', 'evidence'}
STATUSES = {'NOT VERIFIED', 'PENDING USER', 'BLOCKED', 'READY FOR VERIFY', 'PASS', 'FAIL'}
LEVELS = tuple('L' + str(n) for n in range(6))
REQUIRED = {'M1'} | {f'E{n}' for n in range(1, 9)} | {f'F{n:02}' for n in range(1, 33)}


def git(*args):
    return subprocess.check_output(['git', *args], stderr=subprocess.DEVNULL)


def require(condition, message):
    if not condition:
        raise ValueError(message)


def entries(data):
    items = json.loads(data)
    require(isinstance(items, list), 'Expected a list of features')
    found = {}
    for row in items:
        require(isinstance(row, dict) and set(row) == FIELDS, 'Invalid feature fields')
        key = row['id']
        require(isinstance(key, str) and re.fullmatch(r'[A-Z][A-Z0-9_-]{0,31}', key), 'Invalid feature id')
        require(key not in found, 'Duplicate feature id')
        require(all(isinstance(row[k], str) and row[k].strip() for k in FIELDS - {'evidence'}), 'Empty feature metadata')
        require(row['owner'] in ('ai', 'jay') and row['status'] in STATUSES, 'Unknown owner or status')
        require(row['min_evidence'] in LEVELS, 'Unknown evidence minimum')
        require(isinstance(row['evidence'], list), 'Evidence must be an array')
        qualified = False
        for item in row['evidence']:
            require(isinstance(item, dict) and set(item) == {'level', 'ref'}, 'Evidence requires level and ref')
            require(item['level'] in LEVELS, 'Invalid evidence level')
            require(isinstance(item['ref'], str) and re.fullmatch(r'[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}', item['ref']),
                    'Use a short redacted evidence reference')
            qualified |= LEVELS.index(item['level']) >= LEVELS.index(row['min_evidence'])
        require(row['status'] != 'PASS' or qualified, f'{key} needs qualifying evidence')
        found[key] = row
    require(REQUIRED <= found.keys(), 'A required acceptance item is missing')
    return found


def baseline():
    base = os.environ.get('HARNESS_BASE') or 'refs/remotes/origin/main'
    if not os.environ.get('HARNESS_BASE'):
        base = 'refs/remotes/origin/main' if git('branch', '-r', '--list', 'origin/main').strip() else 'refs/heads/main'
    require(base in ('refs/heads/main', 'refs/remotes/origin/main') or re.fullmatch(r'[0-9a-f]{40}', base),
            'Invalid base revision')
    commit = git('rev-parse', '--verify', base + '^{commit}').decode().strip()
    if not git('ls-tree', '--name-only', commit, '--', MANIFEST).strip():
        print('Initial manifest. The base commit has no feature inventory yet.')
        return {}
    return entries(git('show', commit + ':' + MANIFEST))


# Match values and URLs, not legitimate references to environment variable names.
PATTERNS = {
    'private domain': rb'(?:[\w.-]+\.)?(?:agoralab\.co|feishu\.cn|larkoffice\.com|larksuite\.com|atlassian\.net)\b|https?://(?:bitbucket|confluence|jira)\.[\w.-]+',
    'local path': rb'/(?:Users|home)/[^/\s]+/|/(?:private/)?tmp/[t]ingyi(?:/|\b)|~/Documents/[t]ingyi\b',
    'private key': rb'-----BEGIN (?:[A-Z ]+ )?PRIVATE KEY-----',
    'credential assignment': rb'''(?ix)["']?(?:AGORA_APP_(?:ID|CERTIFICATE)|app[_-]?certificate|api[_-]?key|(?:access|refresh|api)[_-]?token|client[_-]?secret|password|cloudflare_api_token|health_secret)["']?\s*[:=]\s*(?!HEALTH_SECRET\b|process\.env\.|env\.)["']?[a-z0-9_+./=-]{12,}''',
    'token': rb'\b(?:gh[pousr]_[a-z0-9_]{25,}|github_pat_[a-z0-9_]{20,}|(?:006|007)[a-z0-9+/]{75,}|eyJ[\w-]{12,}\.eyJ[\w-]{8,}\.[\w-]{10,}|Bearer\s+[a-z0-9._+/=-]{20,}|AKIA[A-Z0-9]{16})',
    'URL credentials': rb'https?://[^\s/@]+:[^\s/@]+@',
}
PRIVATE = re.compile(r'(^|/)(?:\.env(?:\..*)?|\.dev\.vars.*|secrets\.env|brief\.md|progress\.md|usage\.csv|local-session|worker-profile\.json|test-reports|test-assets|diagnostics)(?:/|$)|\.(?:pem|key|har|flac|wav|mp3|aiff|m4a|sqlite)$', re.I)


def scan():
    files = git('ls-files', '-z', '--cached', '--others', '--exclude-standard').split(b'\0')
    count = 0
    for raw in files:
        if not raw:
            continue
        name = os.fsdecode(raw)
        path = Path(name)
        require(not PRIVATE.search(name), 'Private file in checkout. Remove it from the index.')
        require(not path.is_symlink(), 'A symlink would leave the review boundary')
        if not path.exists():
            continue
        require(path.is_file(), 'Unexpected non-file entry')
        data = path.read_bytes()
        for kind, expression in PATTERNS.items():
            hit = re.search(expression, data, flags=re.I)
            if hit:
                line = data.count(b'\n', 0, hit.start()) + 1
                raise ValueError(f'{kind} in {name}:{line}. Redact before committing.')
        count += 1
    print(f'Scanned {count} repository files.')


def main():
    scan()
    features = entries(Path(MANIFEST).read_bytes())
    previous = baseline()
    for key, old in previous.items():
        require(key in features, f'{key} cannot be removed')
        for field in FIELDS - {'status', 'evidence'}:
            require(old[field] == features[key][field], f'{key}: immutable {field} changed')
    print(f'Checked {len(features)} items against {len(previous)} existing items.')


if __name__ == '__main__':
    try:
        main()
    except subprocess.CalledProcessError:
        sys.exit('Cannot resolve the main baseline. Fetch main with full history before checking.')
    except (OSError, UnicodeError, json.JSONDecodeError, TypeError):
        sys.exit('Invalid harness input. Check tracked files and JSON types.')
    except ValueError as error:
        sys.exit(str(error))
