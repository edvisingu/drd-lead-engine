# Vendored browser libraries

The app has no build step and its Content Security Policy only runs scripts
from its own origin (`script-src 'self'`), so client libraries are copied here
and served by the app, never loaded from a CDN. They are not npm dependencies:
`package.json` still has none, and CI still enforces that.

| File | Library | Version | Licence | Loaded |
|---|---|---|---|---|
| `anime.min.js` | [Anime.js](https://animejs.com) | 3.2.2 | MIT (`LICENSE-anime.txt`) | on every page (17 KB) |
| `echarts.common.min.js` | [Apache ECharts](https://echarts.apache.org), "common" build: the usual charts plus tooltip and legend | 5.6.0 | Apache-2.0 (`LICENSE-echarts.txt`, includes NOTICE) | only when a screen with a chart opens (649 KB) |

## Provenance

Both were taken from the npm registry tarballs (`npm pack echarts@5.6.0
animejs@3.2.2`), whose sha512 matched the registry's published integrity:

- `echarts-5.6.0.tgz`: `sha512-oTbVTsXfKuEhxftHqL5xprgLoc0k7uScAwtryCgWF6hPYFLRwOUHiFmHGCBKP5NPFNkDVopOieyUqYGH8Fa3kA==`
- `animejs-3.2.2.tgz`: `sha512-Ao95qWLpDPXXM+WrmwcKbl6uNlC5tjnowlaRYtuVDHHoygjtIPfDUoK9NthrlZsQSKjZXlmji2TrBUAVbiH0LQ==`

sha256 of the files as copied here:

```
55974cf42cc160e6cf9099cd3ed8cdedfaa9779919fcee7e2272c85f6ca30e27  echarts.common.min.js
b5ce1be3c3f530f192e0f2571d1942846096d66119cbada34bfdc912c4873f35  anime.min.js
```

## Rules

- The server serves only the two `.js` files, by exact name (`PUBLIC_FILES` in
  `server/server.js`). Licences and this README are not served.
- Both licence files are `.txt` so they ship inside the Docker image
  (`.dockerignore` drops every `.md`), as the MIT and Apache licences require.
- The "simple" build was tried first and dropped: it has no tooltip or legend
  component, so hovering a bar showed nothing.
- The app must work if either file fails to load: charts fall back to a text
  message, and motion falls back to none.
- Animation is short (300 ms or less) and respects `prefers-reduced-motion`.
  Anime.js is used for dashboard number transitions, bar fills and form
  success/error feedback (import results, the sign-in error), nothing heavier. Nothing on the Go live screen is
  animated: a number caught mid-animation must never be read as the state of
  the compliance gate.

## Updating

Download the new tarball with `npm pack`, compare its sha512 with
`npm view <package>@<version> dist.integrity`, copy the same file names here,
update the table and hashes above, then run `npm run verify` (the UI suite
fails on any console error, including a Content Security Policy violation).
