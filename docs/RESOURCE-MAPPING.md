# Ragnarok resource mapping engine

The browser uses the mounted GRF virtual filesystem as the source of truth. Resource relationships are resolved from explicit identifiers and exact archive paths; the mapper never falls back to an unrelated basename or placeholder asset.

## Implemented in this batch

- Monster database `SpriteName` → exact indexed `.spr` path → paired `.act` when present.
- Map basename → its own `.rsw`, `.gnd`, and `.gat`; incomplete map bundles are reported rather than silently mixing files.
- Explicit sound resource name → exact indexed audio path.
- Resource inventory diagnostics for maps, sprites, animations, and audio.
- Tests for exact matching, missing resources, and incomplete map bundles.

## Mapping rules still requiring source data

- Map → BGM must be populated from the actual client map/BGM configuration or a verified official mapping. A filename that merely contains a town name is not sufficient evidence.
- Skill → effect/sound requires the corresponding skill database and client effect/sound references.
- Job/equipment layering requires the client action/sprite naming tables and sex/job variants.
- Actual GRF archive extraction remains dependent on the user's mounted archives and supported encryption/compression format. Unit tests use synthetic indexes and do not prove that the uploaded archives contain every expected file.

No proprietary GRF content is copied into this repository.
