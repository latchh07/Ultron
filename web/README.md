# Ultron visual frontend

This standalone Vite app provides the visual workspace and navigation. It has no live trial execution or backend connection. The existing application in `../frontend` remains separate.

## Run locally

From this directory, run `npm install` and `npm run dev`. Open the URL printed by Vite.

## Production build

Run `npm run build` to type-check and generate the static site in `dist`. Run `npm run preview` to preview that build locally.

## Design

Colors, typography, spacing, and responsive styles live in `src/styles.css`. The homepage orb uses a canvas animation with reduced-motion and off-screen support. Engine pages currently show visual workspace panels.
