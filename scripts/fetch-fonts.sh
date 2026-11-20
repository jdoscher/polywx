#!/usr/bin/env bash
# Download the OFL fonts polywx uses (Share Tech Mono) into web/fonts as woff2.
# They are committed; rerun only to change fonts. Licences: SIL Open Font License 1.1.
set -euo pipefail
cd "$(dirname "$0")/../web/fonts"
UA='Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36'
css=$(curl -fsS -A "$UA" 'https://fonts.googleapis.com/css2?family=Share+Tech+Mono&display=swap')
# keep only the latin subsets
python3 - "$css" <<'PY'
import re, sys, urllib.request
css = sys.argv[1]
blocks = re.findall(r"/\* (\S+) \*/\s*@font-face \{(.*?)\}", css, re.S)
for subset, body in blocks:
    if subset != "latin":
        continue
    fam = re.search(r"font-family: '([^']+)'", body).group(1)
    wt = re.search(r"font-weight: (\d+)", body).group(1)
    url = re.search(r"url\((\S+?)\)", body).group(1)
    name = f"{fam.replace(' ', '')}-{wt}.woff2"
    urllib.request.urlretrieve(url, name)
    print(name)
PY
