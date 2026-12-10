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
Static scenery is grouped by location for rendering. The separate version-3
collision mesh supplies the original world-space ramp, wall and object triangles.
Both players use the authored outward normals for contact. Upward-facing surfaces
with sufficient slope clearance support the board, and walls use solid contact
with zero restitution.

The route's timed model sequences supply flashing signs, lights and changing
screens. The sequence retains each frame's model, visibility interval and phase.
Compressed transform clips and gameplay-scripted props remain deferred.

The importer reads the distance, color and maximum amount from each course's
compiled fog setup. Sky objects with a compact directional sun record use the
disc's flare sprite at that direction. The renderer supplies the sprite's size
and brightness. Black Diamond's extended flare record remains unsupported.

Twinn Peaks uses the original `CIRA` texture found in Bermuda Berg's bank.
Polarfest's `TOWN` and `COCB` references use `SNOW` and `COGU` from
Polarfest's own bank. The two substitutions appear in `Import.json`.

Each course imports one of the seven original race cues using OpenSlope's
map-index assignment. The `MUSIC/TUNE*.MPF` graph retains the source nodes and
links. The companion `M.MUS` chunks and segmented `O.MUS` overdub become WAVs
in `Audio/Music`. The players use their existing race-music scheduler.

The level's ABK banks supply resident effects, engine samples, and stream
offsets for the wind, crowd, and course effects. The importer preserves the
bank slots and loop files in `Audio/SFX`; it mixes four-channel crowd streams
to stereo for playback. Courses with a wind bank use its loop as the off-board
environment bed. `Audio/SledStormAudio.json` records the bank sources and the
course's original sound marker names and positions. The marker-to-event
bindings, engine mixing, overdub scheduling, speech, and menu and fly-in music
are still pending.

Board glides, carves, jumps, landings, grinds, and boost use the shared SSX Tricky
banks when available. Native OpenSlope can use banks in the same Maps library.
Slopesmith can use a local Tricky course as a donor for a browser-imported ride.

Reimport the course to refresh Slopesmith's local cache. For a native import, use
a fresh output folder.

Use the OpenSlope CLI to list the courses and import Cedar Canyon.

```powershell
openslope_import list 'discs/Sled Storm (USA).bin'
openslope_import extract 'discs/Sled Storm (USA).bin' SLEDSTORM_TRACK01 Maps
```
