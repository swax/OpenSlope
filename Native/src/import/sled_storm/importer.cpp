#include "importer.hpp"
#include "import/containers/disc.hpp"
#include "import/strings.hpp"
#include "openslope/appearance.hpp"
#include "openslope/paths.hpp"
#include "openslope/terrain.hpp"
#include "visuals.hpp"
#include <algorithm>
#include <array>
#include <fstream>
#include <nlohmann/json.hpp>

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
    std::vector<std::uint8_t> geometry, symbols, route, sky, horizon;
};

TrackFiles track_files(const DiscInput& disc, const Course& course, const ImportCancel& cancel) {
    const auto& archive = course.archive;
    const auto header = disc.read(archive.offset, 6);
    const std::size_t end = Bytes{header}.be(2, 2) + 4;
    require(end >= 6 && end <= archive.size, "Invalid Sled Storm VIV header size");
    const auto table = disc.read(archive.offset, end);
    const Bytes bytes{table};
    const auto prefix = "../ART/TRACKS/" + course.track + "/" + course.track;
    TrackFiles files;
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
        auto* file = name == prefix + ".ORD"          ? &files.geometry
                     : name == prefix + ".ORL"        ? &files.symbols
                     : name == prefix + ".DAT"        ? &files.route
                     : name == prefix + "_SKY.CMO"    ? &files.sky
                     : name == prefix + "_GROUND.CMO" ? &files.horizon
                                                      : nullptr;
        if (!file)
            continue;
        require(file->empty() && offset >= end && offset <= archive.size && size > 0 && size <= archive.size - offset,
                "Invalid or duplicate Sled Storm track member");
        *file = decode_refpack(disc.read(archive.offset + offset, size));
        require(!file->empty() && file->size() <= 16 * 1024 * 1024, "Invalid Sled Storm track member size");
    }
    require(!files.geometry.empty() && !files.symbols.empty() && !files.route.empty() && !files.sky.empty() &&
                !files.horizon.empty(),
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
    const auto visuals = write_visuals(track, Bytes{files.sky}, Bytes{files.horizon}, output, cancel);
    notify("Converting Sled Storm terrain and baked color");
    save(output / "Patches.json", {{"Patches", patches(Bytes{files.geometry}, *quantization, visuals, cancel)}});
    notify("Validating Sled Storm terrain and reset route");
    const auto terrain = Terrain::load(output);
    write_route(Bytes{files.route}, terrain, output, cancel);
    require(Appearance::load(terrain).missing.empty(), "Sled Storm terrain texture did not load");
    save(output / "Origin.json", {{"Schema", "openslope-origin/v1"},
                                  {"Origin", "retail"},
                                  {"Game", game},
                                  {"Course", id},
                                  {"RetailData", true},
                                  {"Reasons", {"retail-extract"}}});
    Json outputs = {"AIP.json",    "Instances.json", "Materials.json", "Models.json",
                    "Origin.json", "Patches.json",   "Textures"};
    if (visuals.scenery_triangles)
        outputs.push_back("Meshes");
    if (visuals.sky_triangles)
        outputs.push_back("Skybox");
    save(output / "Import.json", {{"Schema", "openslope-native-import/v1"},
                                  {"Game", game},
                                  {"Course", id},
                                  {"SourcePackage", course->archive.name},
                                  {"Complete", false},
                                  {"TerrainPatches", terrain.patches().size()},
                                  {"Textures", visuals.textures},
                                  {"SceneryTriangles", visuals.scenery_triangles},
                                  {"SkyTriangles", visuals.sky_triangles},
                                  {"UnresolvedMaterialDraws", visuals.unresolved_materials},
                                  {"Outputs", outputs},
                                  {"Deferred",
                                   {"animated-materials", "dynamic-scenery", "source-fog-and-sky-effects",
                                    "object-collision", "audio", "race-rules"}}});
}
} // namespace

const GameImporter sled_storm_importer{accepts, courses, extract};
} // namespace openslope::import_detail
