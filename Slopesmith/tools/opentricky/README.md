# OpenTricky map export

Run the local, single-user Slopesmith editor with `npm run dev`. Open a mountain in the server workspace and choose **File → Export → OpenTricky — custom map + HD detail**. The editor flushes pending saves, checks the project revision, bakes lighting and AI paths, then downloads a ZIP. Expect a few minutes for a large mountain. The local build can finish in the background if the download is cancelled.

Extract the ZIP into `mods/maps` beside the OpenTricky executable. The resulting path should look like `mods/maps/MY_LEVEL/custom.big`. On **Select Venue**, press **R3**, pick your map, and start a race. The venue supplies music and ambient sound. Automatic venue selection and course-specific music overrides are separate features.

The ZIP contains the playable Xbox course, a small `Slopesmith.json` manifest, a preview if the project has one, and `MapDetail.bin`. OpenTricky builds with the optional OTD1 renderer use the full-resolution texture chains and original authored prop meshes. The standard custom-map loader plays the compact course. Keep the BIG and detail file together, since a mismatched pair falls back to compact rendering. Keep your editable Slopesmith mountain separately.

## Local requirements

Install Slopesmith dependencies with `npm ci` in `Slopesmith`. Use Node 24, Python 3.12 with NumPy and Pillow, and the .NET 10 SDK. Build Snowknife with `dotnet build Snowknife/Snowknife/Snowknife.csproj` from the repository root. Import the donor course into the Maps library. A new mountain uses Garibaldi. A reference revision uses the original slot.

The exporter reads local dependencies and your own game data. It never installs files into the game. Set these environment variables before starting the editor if the paths differ. Default paths below are relative to the OpenSlope repository.

| Setting | Default or expected input |
| --- | --- |
| `OPENTRICKY_TOOLS` | `../OpenTricky-Tools/Custom-Maps-Converter` with the converter and lib directories. Tested with f840c43. |
| `OPENTRICKY_PYTHON` | Python executable for the local server, default `python` |
| `OPENTRICKY_SNOWKNIFE` | `Snowknife/Snowknife/bin/Debug/net10.0/snowknife.dll` or a built executable |
| `OPENTRICKY_MAPS` | `Maps` containing the imported donor folder |
| `OPENTRICKY_PS2` | `discs/ssx-tricky-usa.iso` |
| `OPENTRICKY_XBOX` | Xbox Tricky disc image, extracted game or course archive directory. The exporter also looks for a single Tricky XISO in `discs` or the sibling private disc directory. |

The build endpoint accepts a saved project ID and revision only. It is available on loopback in the single-user development server. For a browser-only or hosted project, download its **Snowknife — Mod Manager** export and run the local builder on that ZIP or its extracted course directory. Run this command from `Slopesmith` with a fresh output filename.

```powershell
python -B tools/opentricky/build.py MY_LEVEL.snowknife.zip MY_LEVEL.opentricky.zip
```

Use `--compact-only` to omit the sidecar and `--vertices` to tune the compact authored vertex budget. Existing output files are preserved.

## Compatibility checks

* The Xbox archive has 13 aligned members. Every member is read back and decompressed, and the aligned archive must fit below 16 MiB. The size of a Snowknife texture bank alone cannot establish that the map will load.
* Compact prop indices are 16-bit. The exporter shares equivalent models, keeps gameplay placements and collision references, and simplifies the compact visuals only. The sidecar is limited to 512 MiB, 4,096 images, 16,384 draws and 4,096 pixels per image edge.
* Large terrain tables can pass archive validation and still stall during loading. The working target is 216 terrain pages. Eligible opaque images share a page with edge padding. Slopesmith rewrites their U coordinates in the temporary build before Snowknife generates surface data. Tiling, translucent and prop-shared pages stay separate. The usable budget can vary by venue.
* The map package can contain disc-derived data. Its manifest retains the project's provenance. Keep local builds private.

Run the disc-free tests with `python -B -m unittest discover -s tools/opentricky`. For a course test, load the same ZIP on a standard custom-map build and a build with the OTD1 renderer, then compare terrain orientation, animation, placement and collision during a race.
