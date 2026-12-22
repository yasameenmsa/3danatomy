#!/bin/sh
# Add ONLY the shoulder page to gh-pages; keeps the live main page untouched.
set -e
npm ci
npm run build
rm -rf dist-shoulder
mkdir dist-shoulder
cp -r dist/shoulder.html dist/assets dist/scenes dist-shoulder/
npx --yes gh-pages@6.3.0 -d dist-shoulder --add
rm -rf dist-shoulder
