#!/usr/bin/env bash
# Rebuild assets/tailwind.css after adding NEW Tailwind classes to index.html, then bump ?v=N on the <link> in index.html.
set -e
cd "$(dirname "$0")"
npx --yes tailwindcss@3.4.19 -c tailwind.config.js -i tailwind-in.css -o ../assets/tailwind.css --minify
