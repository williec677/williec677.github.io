"""Compare two Jekyll builds and list every page that changed beyond the Find a Watch nav link.

Usage: python compare-sites.py <before _site> <after _site>
"""
import os
import re
import sys

NAV = re.compile(r'<a href="/watch-search/"( aria-current="page")?>Find a Watch</a>\n?')


def files(root):
    return {os.path.relpath(os.path.join(folder, name), root) for folder, _, names in os.walk(root) for name in names}


before, after = sys.argv[1], sys.argv[2]
old, new = files(before), files(after)
changed, nav_only = [], 0
for name in sorted(old & new):
    a = open(os.path.join(before, name), "rb").read()
    b = open(os.path.join(after, name), "rb").read()
    if a == b:
        continue
    try:
        stripped = NAV.sub("", b.decode())
        if stripped == a.decode():
            nav_only += 1
            continue
    except UnicodeDecodeError:
        pass
    changed.append(name)
print("removed:", sorted(old - new) or "none")
print("added:", sorted(new - old) or "none")
print("pages whose only change is the Find a Watch nav link:", nav_only)
print("other changed files:", changed or "none")
