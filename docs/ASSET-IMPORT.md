# Client asset import

The local client archives reported for this project include `data.grf` and `official_data.grf`. Keep these archives on private storage. Do not upload multi-gigabyte GRF files to GitHub or commit copyrighted client assets.

## Import workflow

1. Confirm that you are authorized to use the client files.
2. Inspect the GRF archive version and encryption compatibility.
3. Use a GRF reader/extractor compatible with that archive.
4. Extract only the resources required by the chosen browser client.
5. Preserve the exact virtual paths expected by the client.
6. Validate SPR/ACT sprites, map files (GAT/GND/RSW), textures, and Lua/LUB data against the client loader.
7. Configure the remote asset service or the browser client's local asset import feature.
8. Test real maps, characters, monsters, and item icons in the browser.

A `.lub` file is compiled client-side Lua data/configuration; it is not itself a sprite image. Do not place files into arbitrary folders without confirming the loader's path mapping.

## Git exclusions

GRF archives and extracted proprietary game assets are excluded from version control by the repository .gitignore. Store only code, configuration templates, and documentation in this public repository unless redistribution rights are confirmed.
