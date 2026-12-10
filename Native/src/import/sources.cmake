# Shared by desktop, Android and the Slopesmith WebAssembly importer.
# Keep sources explicit so new game families have one build registration point.
target_sources(openslope_core PRIVATE
  # Shared orchestration and portable output.
  src/import/loader.cpp
  src/import/session.cpp
  src/import/hash.cpp
  src/import/music_cache.cpp
  src/import/music_assignment.cpp
  src/import/maps.cpp
  src/import/png.cpp

  # SSX Tricky GBA, shared by ROM pickers on every client.
  src/import/ssx_gba/importer.cpp
  src/import/ssx_gba/assets.cpp
  src/import/ssx_gba/course.cpp
  src/import/ssx_gba/terrain.cpp
  src/import/ssx_gba/terrain_curves.cpp
  src/import/ssx_gba/terrain_fit.cpp
  src/import/ssx_gba/terrain_matching.cpp
  src/import/ssx_gba/rails.cpp
  src/import/ssx_gba/sky.cpp
  src/import/ssx_gba/audio.cpp

  # Game-independent disc and archive readers.
  src/import/containers/disc.cpp
  src/import/containers/iso9660.cpp
  src/import/containers/filesystem.cpp
  src/import/containers/big.cpp
  src/import/containers/pak.cpp
  src/import/containers/refpack.cpp
  src/import/containers/rvz.cpp
  src/import/containers/gamecube.cpp

  # 1080 Avalanche.
  src/import/avalanche/importer.cpp
  src/import/avalanche/course.cpp
  src/import/avalanche/music.cpp
  src/import/avalanche/lighting.cpp
  src/import/avalanche/props.cpp
  src/import/avalanche/titles.cpp

  # Jonny Moseley Mad Trix.
  src/import/madtrix/importer.cpp
  src/import/madtrix/audio.cpp
  src/import/madtrix/music.cpp
  src/import/madtrix/props.cpp
  src/import/madtrix/titles.cpp

  # Sled Storm USA (PS2).
  src/import/sled_storm/audio.cpp
  src/import/sled_storm/importer.cpp
  src/import/sled_storm/object.cpp
  src/import/sled_storm/visuals.cpp

  # SSX family registration and per-game conversion.
  src/import/ssx/importer.cpp
  src/import/ssx/original/course.cpp
  src/import/ssx/tricky/course.cpp
  src/import/ssx/streamed/course.cpp
  src/import/ssx/streamed/materials.cpp
  src/import/ssx/streamed/riding_audio.cpp
  src/import/ssx/streamed/ambient_audio.cpp
  src/import/ssx/streamed/playtest.cpp
  src/import/ssx/streamed/effects.cpp
  src/import/ssx/streamed/music.cpp

  # Formats shared within the SSX family.
  src/import/ssx/common/patches.cpp
  src/import/ssx/common/textures.cpp
  src/import/ssx/common/crowd_import.cpp
  src/import/ssx/common/prop_import.cpp
  src/import/ssx/common/path_import.cpp
  src/import/ssx/common/collision_import.cpp
  src/import/ssx/common/logic_import.cpp
  src/import/ssx/common/rail_import.cpp
  src/import/ssx/common/audio_import.cpp
  src/import/ssx/common/world_import.cpp
  src/import/ssx/common/executable.cpp
  src/import/ssx/common/titles.cpp
  src/import/ssx/common/localization.cpp
  src/import/ssx/common/audio_resolver.cpp
)
target_include_directories(openslope_core PRIVATE "${CMAKE_CURRENT_SOURCE_DIR}/src")
target_link_libraries(openslope_core PRIVATE openslope_zstd)
