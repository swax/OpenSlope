# OpenTricky map export

## Play in the browser

On a build with the web player enabled, use either entry point.

- On `/play/<map>`, use the arrow beside **Play** and choose **Play in OpenTricky**. The main **Play** button starts the Slopesmith ride. Published maps and maps saved on this device work without signing in. Private maps keep their existing access rules.
- In the editor, choose **Test (7) → Play in OpenTricky**.

On **Library**, load a reference course from your own disc, open it and use the same **Play** arrow. Slopesmith converts the local map in memory when you start. No sign-in or saved revision is needed. You still need the USA Xbox Tricky disc below to run the game.

- Use the **PS2 disc** to load SSX Tricky maps in Library. The **Xbox disc** supplies the runtime. For direct play, Slopesmith exports its course surfaces and textures. When the layout, UVs, surface classes and texture slots match the Xbox venue, the player also uses that venue's original bump maps, light tiles and direction data. Authored revisions keep their own lighting.
- Other imports bring their source lighting, scenery and race line where available. If the source has baked lighting and no sun, the converter estimates the rider's sun and ambient light from shaded and open snow. Web players with vertex lighting use the imported colours on individual model vertices. Older players use the average for each placement.
- On **1080° Avalanche** and **Jonny Moseley Mad Trix** maps with a start gate but no race line, Slopesmith estimates a downhill route. A city can have more surfaces than a longer mountain run. Where the terrain fits, Slopesmith moves building faces and steep walls to solid scenery so courses such as Las Vegas can run from top to bottom. **Downhill section** offers overlapping runs for larger courses, including three on Antarctica. A practice marker selects the section nearest to it. Other maps without a usable start or route need a course created in **Revise**.
- The game uses Tricky physics and rules. Generated routes, opponent lines and respawns are approximate. Courses designed for vehicles, such as Sled Storm's Cedar Canyon, have steep climbs and long jumps that can stop a snowboarder. **Downhill sprint** is the default there. It races the longest part of the track a rider can carry speed through, sometimes in reverse, and ends well before a full lap. **Full lap** and custom starts use the original route. The lap finishes about 100 metres before its own starting grid, because the game would otherwise count riders at the start as finished. The route menu shows each length. Larger circuits, such as Beast from the East, exceed the game's terrain budget. Slopesmith draws their cliffs, then the snow farthest from the chosen route, as solid scenery. Game-specific events and animations may differ. The player can loop a complete song or join PCM clips in the source's playback order for a continuous recording. Branching and multi-track arrangements fall back to Xbox music.

If the dialog lists missing map assets, use **Load map assets** to import the required courses from your own source disc and return to the map. For example, SSX-Mas uses Elysium Alps from the PS2 disc. These assets are separate from the Xbox disc used to run the game. If a revision uses a server-only repaint on a retail prop, the preview and race can use the matching original disc texture when the placement and material slots still agree.

Choose your own **SSX Tricky (USA) Xbox** ISO or XISO, then **Start race**. Use a recent 64-bit desktop Chromium browser with hardware acceleration. On supported browsers the picker saves a read-only reference after the game verifies the disc. The game reads from the original file throughout the session. After a reload, choose **Start race** and allow read access if prompted. Use **Change ISO** if you moved the file. Browsers without persistent file handles reuse the selection for the current tab only.

The first run verifies the disc, translates its executable, and compiles and links OpenTricky in local workers. Allow several minutes and several GiB of free memory. The browser downloads the tools on demand. A signed-out player reads the published project’s own assets and the device’s local imports. The ISO, generated game, course archive and HD detail stay on this device. The desktop game and ZIP export are independent.

- **Widescreen 16:9** uses the Xbox widescreen camera and the port's proportional HUD. **Classic 4:3** restores the original view. **Auto** adjusts render resolution to the window and sustained frame rate. Fixed resolutions lock the pixel size. Both modes use HD scenery.
- **Clear build** removes this origin's saved game build and releases the tab's prepared course. The next launch recompiles. If browser storage is unavailable, you can play with a temporary build.
- **Forget** removes the saved Xbox file reference and releases the selected disc and course. It leaves the original ISO and the saved game build intact.
- **Restart race** returns to the same start with the current game and map. Exit and reopen to pick up edits. For ten minutes after a successful launch, this tab can reuse one prepared course, including HD assets and music. Slopesmith checks the selected disc, converter, workspace, project, marker, unsaved document and source assets again. A changed course is rebuilt. Edits that leave the full terrain shape and UVs intact can reuse its normals and tangents. Large mountains can still take a minute or more to convert.
- For practice, click an open stretch of trail in the map preview or use **Test → Position → Set custom start** in the editor. Then enable **Practice from custom start** in the OpenTricky dialog. Leave room for six riders and at least five metres before the finish. The grid follows the bank under each rider. On narrow props or complex overlaps, check the countdown for clipping. This adds temporary entry paths for this play session. It preserves the original course, checkpoints and desktop export. Uncheck the option for a race from the gate or use **Reset start** to clear the marker.

| Action | Keyboard |
| --- | --- |
| Steer and lean | W A S D |
| Spins, flips, menus | Arrow keys |
| Jump or confirm | Space |
| Boost or tweak | Shift |
| Grabs | Q E Z X |
| Circle and triangle | C and V |
| Reset rider on the course | Backspace |
| Pause | Enter |
| Return to the map or editor | Esc, **Exit to map** or **Exit to editor** |

A standard browser gamepad also works through the Xbox pad adapter. The game uses OpenTricky's default four-shoulder layout. If the map has a decodable custom race track, it loops separately from the game effects. For a converted course from another title, the player can also loop the first complete single-file song in the local playlist. Otherwise the game retains the disc soundtrack. The custom track uses the authored loop points. Adaptive track changes are outside this browser target.

When playing a revision, the converter uses lighting from matching source placements to calculate the ambient baseline. It can restore static, single-object remodels with an extra named texture page and matching material slots, including their collision meshes. If the source course is unavailable, original Xbox props keep the disc lighting. The browser assigns local lights against the final prop bounds. Some desktop exports select them on the simplified models before expanding the boxes for HD geometry.

### Build the pinned browser player

From `Slopesmith`, install the editor dependencies and activate the emsdk version in [web/versions.json](web/versions.json). Use Python 3.12, Node 24 and Git. The [public player](https://github.com/swax/OpenTricky) is a submodule at `Slopesmith/OpenTricky`. No private repository credentials or game disc are needed to build the site.

```powershell
git submodule update --init -- OpenTricky
. C:/git/emsdk/emsdk_env.ps1
npm run build:opentricky
```

OpenSlope pins the player through the submodule commit in its Git index. The build initializes a missing checkout and exports that exact commit to a temporary directory. Local edits, generated files and a different checked-out branch stay out of the build. The converter commit and SDK version come from `web/versions.json`.

The command runs the web player tests and compares the browser and native platform interfaces. It writes the client to `../temp/opentricky-web/client` and prints the path of a separate static site under `../temp/opentricky-web/`. The same directory holds the converter cache, compiler downloads and Python packages. The ordinary `npm run build` leaves the player out.

To upgrade the player, publish the tested commit to the public fork. From `Slopesmith`, check out that revision in `OpenTricky` and run `git add OpenTricky` in the parent repository. For converter or SDK updates, edit `web/versions.json`. Run `npm run build:opentricky` and the race check below before committing the updated pins in OpenSlope. A newer commit on the fork's main branch has no effect until you update the submodule pin.

### Local development

To prepare the pinned client without building a static site, run `python -B tools/opentricky/web/prepare.py --locked`, then `npm run dev`. On startup the dev server hides a pinned client if the submodule revision or `versions.json` changed. Run the preparation command again and restart the server after a pin change.

To test uncommitted changes in a separate player or converter checkout, use the explicit development path. The static packager rejects these unpinned tools. Rebuild the pinned client before deployment.

```powershell
$web = 'C:/git/OpenTricky-web'
$tools = 'C:/git/OpenTricky-Tools/Custom-Maps-Converter'
python -B "$web/port/web/builder/pack.py" --jobs 6
python -B tools/opentricky/web/prepare.py --opentricky $web --tools $tools
npm run dev
```

The browser needs cross-origin isolation, WebGL 2 with S3TC, OffscreenCanvas, and WebAssembly threads, SIMD and tail calls. The game advances through the first Single Event slot offscreen. The results screen uses the authored title or the project name, simplified to fit the Xbox font. An unrecognized language table keeps the original venue name. This is a single-player race with temporary saves. The browser converter and renderer can differ from desktop OpenTricky.

### Optional local race check

Use a loopback editor URL and a local disc. The test uses Playwright Chromium or the browser set in `OPENTRICKY_CHROME`. It checks an invalid disc, cancellation, cold compilation, reuse of the game and course, both display shapes, restart, cache deletion, disc release and worker shutdown. It blocks external HTTP requests and downloads of a prebuilt game.

```powershell
node tools/opentricky/web/smoke.mjs "http://localhost:5179/editor/MY_LEVEL?project=MY_PROJECT_ID" "C:/path/to/my-disc.iso"
```

For a stricter comparison, supply a desktop HD ZIP exported from the same revision as the optional third argument. Use the matching Custom-Maps-Converter checkout and Python with NumPy and Pillow. Set `OPENTRICKY_TOOLS` or `OPENTRICKY_PYTHON` if they are outside the usual locations.

```powershell
node tools/opentricky/web/smoke.mjs "http://localhost:5179/editor/MY_LEVEL?project=MY_PROJECT_ID" "C:/path/to/my-disc.iso" "C:/path/to/my-course.opentricky.zip"
```

After the race closes, the test pipes compact course data and HD hashes to the local Python checker. It checks geometry, texture mip chains, terrain, prop positions, race lists, splines, audio assignments, lights, flipbooks and each placement's collision and directly attached effects. It resolves record indices and treats both signs of floating-point zero as equal in HD vertex data. It reports differences in prop brightness and local light assignments separately. It does not compare rendered frames, baked lightmap pixels, or every nested script. No ISO or linked game is sent to the checker.

For signed-out reference play, start the enabled site on loopback. Run the following from `Slopesmith`, replacing the paths and port with your own. Supply one or more `COURSE_ID=disc-file` pairs. The test uses a fresh browser profile, imports each course from **Library**, starts every offered section, checks live frames and returns to ordinary **Play**. It blocks external HTTP requests, project API calls and a prebuilt game download. Set `OPENTRICKY_SCREENSHOTS` to a local directory to keep race captures. Test a complete descent separately.

```powershell
node tools/opentricky/web/smoke-references.mjs http://localhost:5181 "C:/discs/tricky.xiso.iso" "SSXOT_WR2_NIGHT=C:/discs/tour.iso" "SSX_SNOW=C:/discs/ssx.bin"
```

The other tested course IDs are `SSX3_ARA1`, `AVALANCHE_CRS01_00`, `MADTRIX_AN_ANTARTICA` and `SLEDSTORM_TRACK01`.

### Releases and static previews

[Packaged deployment](../../docs/060-packaged-deployment.md) runs `npm run build:release` on the Linux build runner.
That command prepares the pinned player, builds the editor with **Play in OpenTricky** and writes `dist` and `dist-server`.
The package includes the browser tools and the **Licenses and source** page. The user's browser compiles the game from their disc.
The native map export endpoint stays development-only.

Use `npm run build:opentricky` for a separate static preview. To rebuild that preview against an already prepared pinned client, run the following command.

```powershell
node --import tsx tools/opentricky/web/static.ts
```

The command verifies the submodule and tool version fingerprint, manifest, allowlist and hashes, then prints the new `../temp/opentricky-web/static-…` directory. It leaves the normal `dist` and its offline cache unchanged. It excludes generated game code and the native desktop ZIP endpoint. It does include the fork's platform source, converter, translator and compiled third-party toolchain. Check the generated license and source page at `/__opentricky/web/licenses.html` on the preview host before publishing.

For a local preview with a workspace project, keep `npm run dev` running. In a second shell, use the **API** port from its output in place of the example port below.

```powershell
node --import tsx tools/opentricky/web/static.ts --preview 55687
```

This builds a new snapshot, prints a loopback preview URL and proxies `/api` to the local server. Only `--preview` starts a listener. Neither command publishes the build.

For another private host, serve the printed directory at the site root on localhost or HTTPS. Apply the included `_headers` and `_redirects` rules or their server equivalents. The document requires `Cross-Origin-Opener-Policy: same-origin` and `Cross-Origin-Embedder-Policy: require-corp`. Use JavaScript MIME types for modules and `application/wasm` for Wasm. Preserve the exact bytes of the internally compressed `.pack` files. Route only editor and navigation pages to the app shell. Keep `/__opentricky/web/` on the same origin, return 404 for missing assets and proxy `/api` to Slopesmith for workspace projects.

For an optional private reference build, see OpenTricky's `port/web/README.md`. That path uses `prepare.py --prebuilt` with `OPENTRICKY_PREBUILT=1` in the local development server. Its generated game binary must stay out of any static package.

## Desktop map export

Run the local, single-user Slopesmith editor with `npm run dev`. Open a mountain in the server workspace and choose **File → Export → OpenTricky — custom map + HD detail**. The editor flushes pending saves, checks the project revision, bakes lighting and AI paths, then downloads a ZIP. Expect a few minutes for a large mountain. The local build can finish in the background if the download is cancelled.

Extract the ZIP into `mods/maps` beside the OpenTricky executable. The resulting path should look like `mods/maps/MY_LEVEL/custom.big`. On **Select Venue**, press **R3**, pick your map, and start a race. The venue supplies music and ambient sound. Automatic venue selection and course-specific music overrides are separate features.

The ZIP contains the playable Xbox course, a small `Slopesmith.json` manifest, a preview if the project has one, and `MapDetail.bin`. OpenTricky builds with the OTD1 renderer load the HD detail automatically. Imported maps without a native Tricky course slot need `MapDetail.bin` for their original scenery and lighting. The compact course supplies gameplay geometry, but its visuals can differ. Keep the BIG and detail file together, since a mismatched pair falls back to compact rendering. Keep your editable Slopesmith mountain separately.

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

For the disc-free tests, install NumPy and Pillow and run the following from Slopesmith after `npm run build:release`.

```powershell
$env:PYTHONPATH = "tools/opentricky/web;dist/__opentricky/web/converter.zip"
python -B -m unittest discover -s tools/opentricky
```

Use a colon as the path separator on Linux. For a course test, load the same ZIP on a standard custom-map build and a build with the OTD1 renderer, then compare terrain orientation, animation, placement and collision during a race.
