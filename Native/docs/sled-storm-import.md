# Sled Storm disc import

OpenSlope reads the USA PlayStation 2 disc as a Mode 2 Form 1 BIN or a 2048-byte
sector ISO. Select it in the player's **ISO Sources** menu or in Slopesmith's
**Map library** at `/isos`. Select a course, then **Extract** in the player or
**Load local** in Slopesmith. Slopesmith exposes **Play** and **Inspect** after
the course is loaded.

The importer reads all seven course archives. It converts the 9 × 9 terrain
grids into portable bicubic patches with their original texture coordinates
and baked vertex colors. The main route supplies supported start and reset points.
The track object's static scenery and water surfaces use the original indexed
textures and baked vertex colors. The separate sky and ground models supply the
dome and horizon textures and geometry. Extracted assets come from the local disc.

The track and backdrop objects supply texture binds through their relocated draw
commands. The importer decodes the embedded 4-bit and 8-bit SHPS images and
converts the authored triangle strips and lists to the shared map format.
Static scenery is grouped by location for rendering. Draws whose texture is
missing from the track object use a neutral texture and contribute to
`UnresolvedMaterialDraws` in `Import.json`.

The conversion uses the base texture and alpha for each draw. Animated materials,
dynamic scenery, distance fog, lens flares, object collision, audio and race rules
remain outside the current import. Slopesmith refreshes the previous terrain-only
cache on reimport. For an existing native import, use a fresh output folder to view
the new conversion while keeping the earlier map.

Use the OpenSlope CLI to list the courses and import Cedar Canyon.

```powershell
openslope_import list 'discs/Sled Storm (USA).bin'
openslope_import extract 'discs/Sled Storm (USA).bin' SLEDSTORM_TRACK01 Maps
```
