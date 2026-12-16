# OpenTricky map export

## Play in the browser

The optional **Test (7) → Play in OpenTricky** button starts a single-player Xbox race on the current edited mountain. It is available in the local, single-user development editor when the private browser runtime is installed. Select your authored mountain in Test mode, choose your own **SSX Tricky (USA) Xbox** ISO or XISO, and press **Start race**. Camera, avatar, start markers and game modes in Slopesmith's own simulator are separate from OpenTricky.

The editor takes an in-memory snapshot including unsaved edits. It reads any needed project assets normally. A browser worker checks the disc, builds the Xbox course with HD geometry and textures, and hands the result directly to the game worker. The worker reads files from the selected ISO on demand. The disc, compiled course and HD payload stay on the client. There is no ZIP installation, server conversion job, native game window or change to a save file. **Forget** clears the disc selection in this tab. The next race always rebuilds from the current mountain.

| Action | Keyboard |
| --- | --- |
| Steer and lean | W A S D |
| Spins, flips, menus | Arrow keys |
| Jump or confirm | Space |
| Boost or tweak | Shift |
| Grabs | Q E Z X |
| Circle and triangle | C and V |
| Pause | Enter |
| Return to the editor | Esc or **Exit to editor** |

A standard browser gamepad also works through the Xbox pad adapter. The game uses OpenTricky's default four-shoulder layout. If the map has a decodable custom race track, it loops separately from the game effects. Otherwise the game retains the disc soundtrack. The custom track uses the authored loop points. Adaptive track changes are outside this browser target.

### One-time local setup

Use the OpenTricky checkout containing `port/web`, a generated game from your own disc, and a matching Custom-Maps-Converter checkout (tested at `f840c43`). See `port/web/README.md` there for the browser build. Use the normal Slopesmith dependencies and Python 3.12. Example commands from the Slopesmith folder follow. Adjust the three paths for your machine.

```powershell
$web = 'C:/git/OpenTricky-web'
$sdk = 'C:/git/emsdk'
$generated = 'C:/git/OpenTricky'
python -B "$web/port/web/build.py" --sdk $sdk --source $generated --jobs 4
python -B tools/opentricky/web/prepare.py --opentricky $web
npm run dev
```

`--source` can name the same checkout as `$web` when that checkout has a generated game. Add `--tools C:/git/OpenTricky-Tools/Custom-Maps-Converter` to preparation to override the default converter location. The initial preparation downloads pinned Pyodide, NumPy and Pillow packages, verifies their checksums and keeps them in the ignored repository `temp/opentricky-web` folder. Rebuild after changing the C host and rerun preparation after changing either worker or converter. Restart the local development server when installing or removing the runtime. The browser path uses the Xbox disc directly and does not require a second PS2 ISO or a Snowknife repack.

**Keep the generated runtime private.** It contains code generated from the game. The dev server serves only the runtime manifest and listed dependencies through a read-only loopback route. It uses cross-origin isolation to support shared WebAssembly memory. The feature is disabled in hosted, proxied and account-protected instances. No game data or generated code belongs in source control or a public deployment.

Use a recent 64-bit desktop Chromium browser with hardware acceleration, WebGL 2, S3TC, OffscreenCanvas and WebAssembly threads, SIMD and tail calls. A large mountain can take a minute or more to build and uses substantial memory. Render resolution controls the 4:3 canvas independently of HD asset quality. This experimental target uses the first Single Event slot and the original race start. It does not run multiplayer, persistent saves or launcher settings. Some effects can differ from desktop OpenTricky. Use the regular ZIP export below for desktop play.

### Optional local race check

From Slopesmith, run the following with a private editor URL and a local Xbox disc. This check uses the installed Playwright Chromium binary or the path in `OPENTRICKY_CHROME`. It rejects non-loopback URLs, blocks external HTTP requests, exercises a bad disc and cancellation, launches two races, and checks that all OpenTricky workers shut down. It creates no game fixtures or recordings.

```powershell
node tools/opentricky/web/smoke.mjs "http://localhost:5179/editor/MY_LEVEL?project=MY_PROJECT_ID" "C:/path/to/my-disc.iso"
```

## Desktop map export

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
