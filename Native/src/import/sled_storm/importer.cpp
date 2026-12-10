#include "importer.hpp"
#include "audio.hpp"
#include "import/containers/disc.hpp"
#include "import/strings.hpp"
#include "openslope/appearance.hpp"
#include "openslope/paths.hpp"
#include "openslope/terrain.hpp"
#include "visuals.hpp"
#include <algorithm>
#include <array>
#include <fstream>
#include <iomanip>
#include <nlohmann/json.hpp>
#include <numbers>

namespace openslope::import_detail {
namespace {
using Json = nlohmann::json;
using namespace sled_storm;

constexpr std::string_view game = "sled-storm";
constexpr auto executable = "SLUS_203.63"; // repo-hygiene: allow[boot-elf] -- USA disc identity
// LEVEL2 contains the third loading screen (Polarfest), and LEVEL3 contains the second (Bermuda Berg).
constexpr std::array titles{"Cedar Canyon", "Polarfest",   "Bermuda Berg", "Beast from the East",
                            "Rumble Ridge", "Twinn Peaks", "Black Diamond"};

struct Course {
    DiscCourse info;
    Extent archive;
    std::string track;
};

bool accepts(const DiscInput& disc) {
    if (!iso9660_disc(disc))
        return false;
    const Iso iso(disc);
    return std::ranges::any_of(iso.children(iso.find("")),
                               [](const auto& entry) { return !entry.directory && upper(entry.name) == executable; });
}

std::vector<Course> catalogue(const DiscInput& disc, const ImportCancel& cancel) {
    const Iso iso(disc);
    const auto root = iso.children(iso.find(""));
    std::vector<Course> courses;
    for (unsigned i = 0; i < titles.size(); ++i) {
        check_cancel(cancel);
        const auto package = "LEVEL" + std::to_string(i + 1) + ".VIV";
        const auto entry = std::ranges::find_if(
            root, [&](const auto& file) { return !file.directory && upper(file.name) == package; });
        if (entry == root.end())
            continue;
        const auto header = disc.read(entry->offset, static_cast<std::size_t>(std::min(entry->size, std::uint64_t{6})));
        require(header.size() == 6 && Bytes{header}.be(0, 2) == 0xc0fb, "Invalid Sled Storm level archive");
        const auto track = "TRACK0" + std::to_string(i + 1);
        courses.push_back({{"SLEDSTORM_" + track, entry->size, titles[i], "sled-storm-usa"}, *entry, track});
    }
    require(!courses.empty(), "Sled Storm disc has no level archives");
    return courses;
}

std::vector<DiscCourse> courses(const DiscInput& disc, const ImportCancel& cancel) {
    std::vector<DiscCourse> result;
    for (auto& course : catalogue(disc, cancel))
        result.push_back(std::move(course.info));
    return result;
}

struct TrackFiles {
    std::vector<std::uint8_t> geometry, symbols, route, sky, horizon, collision, fog;
    SceneryModels scenery_models;
    SoundBanks sound_banks;
};

TrackFiles track_files(const DiscInput& disc, const Course& course, const ImportCancel& cancel, bool art_only = false) {
    const auto& archive = course.archive;
    const auto header = disc.read(archive.offset, 6);
    const std::size_t end = Bytes{header}.be(2, 2) + 4;
    require(end >= 6 && end <= archive.size, "Invalid Sled Storm VIV header size");
    const auto table = disc.read(archive.offset, end);
    const Bytes bytes{table};
    const auto prefix = "../ART/TRACKS/" + course.track + "/" + course.track;
    const auto script_prefix = "../ART/TRACKS/" + course.track + "/SCRIPTS/";
    const auto model_prefix = "../ART/TRACKS/" + course.track + "/MODELS/";
    constexpr std::string_view sound_prefix = "../AUDIO/";
    TrackFiles files;
    std::size_t scenery_bytes = 0, sound_bytes = 0;
    std::size_t p = 6;
    for (unsigned i = 0, count = bytes.be(4, 2); i < count; ++i) {
        check_cancel(cancel);
        bytes.range(p, 7);
        const auto offset = bytes.be(p, 3), size = bytes.be(p + 3, 3);
        p += 6;
        const auto start = p;
        while (p < end && table[p])
            ++p;
        require(p < end && p - start <= 512, "Invalid Sled Storm VIV member name");
        const auto name = upper(bytes.text(start, p - start));
        ++p;
        // VIV names are literal labels. Read the selected members in place.
        auto* file = name == prefix + ".ORD" ? &files.geometry : name == prefix + ".ORL" ? &files.symbols : nullptr;
        const bool scenery_model = !art_only && name.starts_with(model_prefix) && name.ends_with(".CMO");
        const bool sound_bank = !art_only && name.starts_with(sound_prefix) && name.ends_with(".ABK");
        if (!file && !art_only) {
            if (scenery_model) {
                const auto model = name.substr(model_prefix.size(), name.size() - model_prefix.size() - 4);
                require(
                    !model.empty() && model.size() <= 32 && files.scenery_models.size() < 256 &&
                        std::ranges::all_of(
                            model, [](char c) { return (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9') || c == '_'; }),
                    "Invalid Sled Storm scenery model name");
                if (files.scenery_models.contains(model))
                    continue;
                file = &files.scenery_models[model];
            } else if (sound_bank) {
                const auto bank = name.substr(sound_prefix.size(), name.size() - sound_prefix.size() - 4);
                require(
                    !bank.empty() && bank.size() <= 24 && files.sound_banks.size() < 32 &&
                        std::ranges::all_of(
                            bank, [](char c) { return (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9') || c == '_'; }),
                    "Invalid Sled Storm audio bank name");
                file = &files.sound_banks[bank];
            } else
                file = name == prefix + ".DAT"                  ? &files.route
                       : name == prefix + "_SKY.CMO"            ? &files.sky
                       : name == prefix + "_GROUND.CMO"         ? &files.horizon
                       : name == prefix + ".SCM"                ? &files.collision
                       : name == script_prefix + "LEVELFOG.SMC" ? &files.fog
                                                                : nullptr;
        }
        if (!file)
            continue;
        require(file->empty() && offset >= end && offset <= archive.size && size > 0 && size <= archive.size - offset,
                "Invalid or duplicate Sled Storm track member");
        *file = decode_refpack(disc.read(archive.offset + offset, size));
        require(!file->empty() && file->size() <= 16 * 1024 * 1024, "Invalid Sled Storm track member size");
        if (scenery_model) {
            scenery_bytes += file->size();
            require(scenery_bytes <= 32 * 1024 * 1024, "Sled Storm scenery models exceed their size limit");
        }
        if (sound_bank) {
            sound_bytes += file->size();
            require(sound_bytes <= 8 * 1024 * 1024, "Sled Storm audio banks exceed their size limit");
        }
    }
    require(!files.geometry.empty() && !files.symbols.empty() &&
                (art_only || (!files.route.empty() && !files.sky.empty() && !files.horizon.empty())),
            "Sled Storm archive is missing track data");
    return files;
}

using Controls = std::array<Vec3, 16>;

void fit_cubic(std::array<Vec3, 4>& p) {
    // Samples at 0, 1/4, 3/4 and 1 converted to Bernstein controls.
    const auto b = (p[1] * 24 - p[2] * 8 - p[0] * 10 + p[3] * 3) / 9;
    p[2] = (p[2] * 24 - p[1] * 8 - p[3] * 10 + p[0] * 3) / 9;
    p[1] = b;
}

void fit_surface(Controls& p) {
    for (unsigned axis = 0; axis < 2; ++axis) {
        for (unsigned fixed = 0; fixed < 4; ++fixed) {
            const auto index = [&](unsigned i) { return axis ? i * 4 + fixed : fixed * 4 + i; };
            std::array<Vec3, 4> curve;
            for (unsigned i = 0; i < 4; ++i)
                curve[i] = p[index(i)];
            fit_cubic(curve);
            for (unsigned i = 0; i < 4; ++i)
                p[index(i)] = curve[i];
        }
    }
}

void write_patch(Json& patches, Controls points, Controls lights, const std::string& texture, const UvCorners& uv) {
    fit_surface(points);
    fit_surface(lights);
    std::array<std::array<double, 3>, 16> coordinates, colors;
    // EAGL's grid winding is reversed in the portable patch basis. Transpose
    // both control nets and the UV corners so every sample keeps its attributes.
    for (unsigned i = 0; i < 16; ++i) {
        const auto source = (i % 4) * 4 + i / 4;
        coordinates[i] = raw(points[source]);
        const auto light = lights[source];
        std::array rgb{light.x, light.y, light.z};
        for (auto& c : rgb)
            c = std::clamp(c, -16., 16.);
        colors[i] = rgb;
    }
    patches.push_back({{"PatchName", "Sled Storm terrain " + std::to_string(patches.size() + 1)},
                       {"Points", coordinates},
                       {"LightColorPoints", colors},
                       {"UVPoints", {uv[0], uv[2], uv[1], uv[3]}},
                       {"TexturePath", texture},
                       {"LightmapID", -1},
                       {"LightMapPoint", {0, 0, 0, 0}},
                       {"SurfaceType", 1},
                       {"TrickOnlyPatch", false}});
}

Json patches(Bytes bytes, const Quantization& quant, const Visuals& visuals, const ImportCancel& cancel) {
    Json result = Json::array();
    // The EAGL terrain packet uploads a 9 by 9 grid plus one padding vector.
    // Rows are stored alternating from the two outside edges toward the middle.
    constexpr std::array samples{0, 1, 3, 4};
    constexpr std::size_t positions_size = 82 * 6, colors_size = 82 * 4;
    for (std::size_t p = 12; p + 4 <= bytes.data.size(); p += 4) {
        if (p % 4096 == 0)
            check_cancel(cancel);
        const auto command = bytes.le(p);
        if (command != 0x7952c00d && command != 0x7952c016)
            continue;
        if (bytes.le(p - 12) != 0x43000000 || bytes.le(p - 8) != 0x43000000 || bytes.le(p - 4) != 0x3f800000)
            continue;
        const auto start = p + 4;
        const auto color = start + positions_size + 16;
        bytes.range(color, 4 + colors_size);
        const auto color_command = command == 0x7952c00d ? 0x6e52c05fu : 0x6e52c068u;
        require(bytes.le(color) == color_command, "Invalid Sled Storm terrain color packet");
        const auto material = visuals.tiles.find(start);
        require(material != visuals.tiles.end(), "Sled Storm terrain packet has no draw");
        const auto& tile = material->second;
        for (unsigned row : {0u, 4u}) {
            for (unsigned col : {0u, 4u}) {
                require(result.size() < 20000, "Sled Storm course exceeds the terrain patch limit");
                Controls points, lights;
                for (unsigned r = 0; r < 4; ++r) {
                    for (unsigned c = 0; c < 4; ++c) {
                        const auto index = terrain_rows[row + samples[r]] * 9 + col + samples[c];
                        points[r * 4 + c] = quant.decode(bytes, start + index * 6);
                        const auto rgb = bytes.data.subspan(color + 4 + index * 4, 3);
                        lights[r * 4 + c] = Vec3{double(rgb[0]), double(rgb[1]), double(rgb[2])} / 128.;
                    }
                }
                write_patch(result, points, lights, tile.texture, tile.uv[row / 2 + col / 4]);
            }
        }
        p = color + colors_size;
    }
    require(!result.empty(), "Sled Storm track contains no supported terrain packets");
    return result;
}

void save(const std::filesystem::path& path, const Json& document) {
    std::ofstream file(path, std::ios::binary);
    file << document << '\n';
    if (!file)
        throw std::runtime_error("Cannot write Sled Storm map file: " + path.string());
}

bool write_world(Bytes script, const TrackObject& sky, const std::string& course, const std::filesystem::path& output) {
    Json world{{"Schema", "openslope-world/v1"}, {"Course", course}};
    if (!script.data.empty()) {
        // Decode the four literal arguments in the level's compiled fog setup. No scripts are executed.
        constexpr std::string_view names("fog::colour\0fog::neardist\0fog::fardist\0fog::faramount\0", 54);
        require(script.le(0) == 1 && script.le(20) == 4 && script.le(24) == 64 && script.le(28) == names.size() &&
                    script.text(64, names.size()) == names && script.le(0x96, 2) == 0 && script.le(0x98, 2) == 2,
                "Unsupported Sled Storm fog script");
        const auto literal = [&](std::size_t at, unsigned previous_property, unsigned opcode) {
            require(script.le(at - 8, 2) == previous_property && script.le(at - 6) == opcode &&
                        script.le(at - 2, 2) == 1,
                    "Invalid Sled Storm fog argument");
            return script.number(at);
        };
        const auto start = literal(0xb2, 0, 5), end = literal(0xbe, 1, 3), amount = literal(0xca, 2, 3);
        require(script.le(0xce, 2) == 3 && script.le(0xd0) == 3, "Invalid Sled Storm fog script ending");
        require(start >= 0 && end > start && end <= 10000 && amount >= 0, "Invalid Sled Storm fog parameters");
        std::array<int, 3> colour;
        for (unsigned i = 0; i < colour.size(); ++i)
            colour[i] = static_cast<int>(std::lround(std::clamp(script.number(0x9a + i * 4), 0.f, 1.f) * 255));
        world["Fog"] = {{"Enabled", amount > 0},
                        {"Start", start},
                        {"End", end},
                        {"Color", colour},
                        {"Amount", std::min(1.f, amount)}};
    }
    for (const auto& symbol : sky.symbols) {
        if (symbol.section != 1 || symbol.name != "Flare.sun_flare")
            continue;
        const auto direction = point(sky.data, symbol.offset);
        // The compact record starts with an authored sky direction. Larger non-directional records
        // do not supply a supported directional flare.
        if (const auto magnitude = length(direction); magnitude >= .1 && magnitude <= 1.01) {
            const auto unit = direction / magnitude;
            constexpr double degrees = 180 / std::numbers::pi;
            write_flare_texture(sky, output);
            world["Glare"] = {{"Enabled", true},
                              {"AzimuthDegrees", std::atan2(-unit.z, unit.x) * degrees},
                              {"ElevationDegrees", std::asin(unit.y) * degrees},
                              {"CoreColour", {255, 255, 255}},
                              {"RimColour", {255, 255, 255}},
                              {"FanIntensity", 0},
                              {"SpriteIntensity", 0.65},
                              {"SpriteTexture", flare_texture},
                              {"DistanceUnits", 50000},
                              {"SizeUnits", 6800}};
        }
        break;
    }
    if (world.size() == 2)
        return false;
    save(output / "World.json", world);
    return true;
}

std::size_t write_scenery_collision(Bytes bytes, const std::filesystem::path& output, const ImportCancel& cancel) {
    if (bytes.data.empty())
        return 0;
    const auto count = bytes.le(4);
    require(bytes.le(0) == 3 && count && count <= 50000, "Invalid Sled Storm collision header");
    constexpr std::size_t stride = 64;
    const auto groups = 8 + count * stride;
    const auto group_count = bytes.le(groups);
    require(group_count && group_count <= count && bytes.data.size() == groups + 4 + group_count * 12,
            "Invalid Sled Storm collision groups");
    unsigned covered = 0;
    for (unsigned i = 0; i < group_count; ++i) {
        const auto group = groups + 4 + i * 12;
        const auto size = bytes.le(group + 4);
        require(bytes.le(group) == covered && size && size <= count - covered,
                "Invalid Sled Storm collision group range");
        covered += size;
    }
    require(covered == count, "Incomplete Sled Storm collision groups");

    const auto directory = output / "Collision";
    std::filesystem::create_directory(directory);
    constexpr auto filename = "sled-storm-scenery.obj";
    std::ofstream obj(directory / filename, std::ios::binary);
    obj << std::setprecision(10);
    std::size_t triangles = 0;
    for (unsigned i = 0; i < count; ++i) {
        check_cancel(cancel);
        const auto at = 8 + i * stride;
        const auto a = point(bytes, at), b = point(bytes, at + 16), c = point(bytes, at + 32);
        const auto normal = point(bytes, at + 48);
        const auto area = cross(b - a, c - a);
        const auto orientation = dot(area, normal);
        if (length(area) <= 1e-8 || std::abs(orientation) <= 1e-8)
            continue;
        // Source normals point outwards even when the vertices come from a reversed strip.
        for (const auto v : {a, orientation > 0 ? b : c, orientation > 0 ? c : b}) {
            const auto p = raw(v);
            obj << "v " << p[0] << ' ' << p[1] << ' ' << p[2] << '\n';
        }
        const auto p = raw(normal / 100.);
        obj << "vn " << p[0] << ' ' << p[1] << ' ' << p[2] << '\n';
        const auto first = triangles * 3 + 1;
        ++triangles;
        obj << 'f';
        for (unsigned j = 0; j < 3; ++j)
            obj << ' ' << first + j << "//" << triangles;
        obj << '\n';
    }
    obj.close();
    require(bool(obj) && triangles, "Cannot write Sled Storm scenery collision");

    const auto append = [&](const char* name, const char* key, Json row) {
        const auto path = output / name;
        std::ifstream input(path);
        auto doc = Json::parse(input);
        input.close();
        auto& rows = doc.at(key);
        const auto index = rows.size();
        rows.push_back(std::move(row));
        save(path, doc);
        return index;
    };
    const auto model = append("Models.json", "Models",
                              {{"ModelName", "Sled Storm scenery collision"},
                               {"ModelObjects", {{{"ParentID", -1}, {"MeshData", Json::array()}}}}});
    append("Instances.json", "Instances",
           {{"InstanceName", "Sled Storm scenery collision"},
            {"ModelID", model},
            {"Location", {0, 0, 0}},
            {"Rotation", {0, 0, 0, 1}},
            {"Scale", {1, 1, 1}},
            {"Visable", false},
            {"CollsionMode", 1},
            {"CollsionModelPaths", {filename}},
            {"PlayerCollision", true},
            {"PlayerBounce", true},
            {"PlayerBounceAmmount", 0},
            {"SurfaceType", 1},
            {"U0", 1}});
    return triangles;
}

void write_route(Bytes bytes, const Terrain& terrain, const std::filesystem::path& output, const ImportCancel& cancel) {
    require(bytes.le(0) == 30, "Unsupported Sled Storm route version");
    const auto start = bytes.le(28), count = bytes.le(36);
    constexpr unsigned stride = 56;
    require(start >= 112 && count >= 2 && count <= 4096, "Invalid Sled Storm route table");
    bytes.range(start, count * stride);
    std::vector<Vec3> nodes;
    for (unsigned i = 0; i < count; ++i) {
        check_cancel(cancel);
        const auto at = start + i * stride;
        require(bytes.le(at) == 0 && bytes.le(at + 4) == i, "Invalid Sled Storm main route waypoint");
        auto node = point(bytes, at + 12);
        const auto support = terrain.intersect(node + Vec3{0, 2, 0}, node - Vec3{0, 14, 0});
        if (support && support->normal.y > .45 &&
            !terrain.intersect(support->point + Vec3{0, .2, 0}, support->point + Vec3{0, 2, 0})) {
            nodes.push_back(support->point);
        }
    }
    require(nodes.size() >= 2, "No supported Sled Storm start and reset route was found");
    Json steps = Json::array();
    for (std::size_t i = 1; i < nodes.size(); ++i)
        steps.push_back(raw(nodes[i] - nodes[i - 1]));
    save(output / "AIP.json", {{"AIPaths",
                                {{{"Type", 2},
                                  {"PathPos", raw(nodes.front())},
                                  {"PathPoints", steps},
                                  {"U3", 50},
                                  {"Respawnable", true},
                                  {"PathEvents", Json::array()}}}},
                               {"RaceLines", Json::array()},
                               {"StartPosList", {0}}});
    require(CoursePaths::load(output).start_pose().has_value(), "Sled Storm start did not load");
}

void extract(const DiscInput& disc, const std::string& id, const std::filesystem::path& output,
             const ImportProgress& progress, const ImportCancel& cancel) {
    const auto entries = catalogue(disc, cancel);
    const auto course = std::ranges::find_if(entries, [&](const auto& entry) { return entry.info.name == id; });
    require(course != entries.end(), "Unknown Sled Storm course");
    const auto notify = [&](const char* message) {
        check_cancel(cancel);
        if (progress)
            progress(message);
    };
    notify("Reading Sled Storm track data");
    auto files = track_files(disc, *course, cancel);
    files.geometry.insert(files.geometry.end(), files.symbols.begin(), files.symbols.end());
    const TrackObject track(Bytes{files.geometry});
    const auto quantization = track.quantization();
    require(quantization.has_value(), "Sled Storm track object has no terrain scale");
    notify("Converting Sled Storm textures, scenery and sky");
    const TrackObject sky(Bytes{files.sky});
    TrackFiles shared_art;
    std::optional<TrackObject> shared;
    if (course->track == "TRACK06") {
        const auto bermuda = std::ranges::find(entries, "TRACK03", &Course::track);
        if (bermuda != entries.end()) {
            shared_art = track_files(disc, *bermuda, cancel, true);
            shared_art.geometry.insert(shared_art.geometry.end(), shared_art.symbols.begin(), shared_art.symbols.end());
            shared.emplace(Bytes{shared_art.geometry});
        }
    }
    const auto visuals = write_visuals(track, sky, Bytes{files.horizon}, Bytes{files.route}, files.scenery_models,
                                       shared ? &*shared : nullptr, course->track, output, cancel);
    const auto world = write_world(Bytes{files.fog}, sky, id, output);
    notify("Converting Sled Storm scenery collision");
    const auto collision_triangles = write_scenery_collision(Bytes{files.collision}, output, cancel);
    notify("Converting Sled Storm terrain and baked color");
    save(output / "Patches.json", {{"Patches", patches(Bytes{files.geometry}, *quantization, visuals, cancel)}});
    notify("Validating Sled Storm terrain and reset route");
    const auto terrain = Terrain::load(output);
    write_route(Bytes{files.route}, terrain, output, cancel);
    require(Appearance::load(terrain).missing.empty(), "Sled Storm terrain texture did not load");
    notify("Converting Sled Storm course sounds");
    write_sounds(disc, id, files.sound_banks, Bytes{files.route}, output, cancel);
    const auto music = write_music(disc, id, output, progress, cancel);
    save(output / "Origin.json", {{"Schema", "openslope-origin/v1"},
                                  {"Origin", "retail"},
                                  {"Game", game},
                                  {"Course", id},
                                  {"RetailData", true},
                                  {"Reasons", {"retail-extract"}}});
    Json outputs = {"AIP.json",    "Audio",       "Instances.json", "Materials.json",
                    "Models.json", "Origin.json", "Patches.json",   "Textures"};
    if (visuals.scenery_triangles)
        outputs.push_back("Meshes");
    if (visuals.sky_triangles)
        outputs.push_back("Skybox");
    if (collision_triangles)
        outputs.push_back("Collision");
    if (world)
        outputs.push_back("World.json");
    save(output / "Import.json", {{"Schema", "openslope-native-import/v1"},
                                  {"Game", game},
                                  {"Course", id},
                                  {"SourcePackage", course->archive.name},
                                  {"Complete", false},
                                  {"TerrainPatches", terrain.patches().size()},
                                  {"Textures", visuals.textures},
                                  {"SceneryTriangles", visuals.scenery_triangles},
                                  {"SkyTriangles", visuals.sky_triangles},
                                  {"SceneryCollisionTriangles", collision_triangles},
                                  {"AnimatedSceneryPlacements", visuals.animated_placements},
                                  {"UnresolvedMaterialDraws", visuals.unresolved_materials},
                                  {"MaterialSubstitutions", visuals.material_substitutions},
                                  {"MusicSongs", music},
                                  {"Outputs", outputs},
                                  {"Deferred",
                                   {"animated-materials", "scenery-transform-clips", "scripted-scenery",
                                    "sound-event-routing", "speech", "menu-and-fly-in-music", "race-rules"}}});
}
} // namespace

const GameImporter sled_storm_importer{
    accepts, courses, extract, nullptr,
    [](const DiscInput& disc, const std::string& id, const std::filesystem::path& output,
       const ImportProgress& progress,
       const ImportCancel& cancel) { write_music(disc, id, output, progress, cancel); }};
} // namespace openslope::import_detail
