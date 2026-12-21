# Bundled brand fonts

Karla, Playfair Display, and DM Mono are stored locally so application builds
do not depend on Google Fonts being reachable. They are loaded with
`next/font/local` in `../layout.tsx`; the existing CSS variables and brand
families are retained. This applies to the Public, Registered, and Team tiers.

The original normal-style TTF files came from the official Google Fonts
repository at the commit recorded in `sources.json`. That manifest includes
source URLs, source/output SHA-256 hashes, weight ranges, and character counts.

The files were losslessly recompressed as WOFF2 with fontTools 4.60.2 and
Brotli 1.2.1 (no glyph subsetting, outline edits, or axis changes). To reproduce,
load each source with `TTFont(path, recalcTimestamp=False)`, set
`font.flavor = 'woff2'`, and save it under the recorded output filename.
All four output character maps were checked against their original TTFs.

Each family is distributed under its accompanying SIL Open Font License.
Keep the three `*-OFL.txt` files with these assets.
