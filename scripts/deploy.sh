#!/bin/sh
# Build the site (main page + shoulder page) and publish it to gh-pages.
set -e
npm ci
npm run build
cp demo.mp4 dist/
npx --yes gh-pages@6.3.0 -d dist
