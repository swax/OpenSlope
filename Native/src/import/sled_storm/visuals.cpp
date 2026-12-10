#include "visuals.hpp"
#include "import/strings.hpp"
#include <algorithm>
#include <fstream>
#include <iomanip>
#include <nlohmann/json.hpp>
#include <sstream>
#include <tuple>

namespace openslope::import_detail::sled_storm {
namespace {
using Json = nlohmann::json;
constexpr auto neutral_texture = "sled-storm-neutral.png";

void save(const std::filesystem::path& path, const std::string& contents) {
    std::ofstream file(path, std::ios::binary);
    file << contents;
    require(bool(file), "Cannot write Sled Storm visual asset");
}

struct Art {
    std::string path;
    std::string alpha;
};

using ArtBank = std::map<std::string, Art>;

Image decode_shape(Bytes data, const Symbol& shape, const std::string& name) {
    // __Shape points at the base image chunk in a single-image SHPS bank.
    constexpr std::size_t directory_size = 112;
    require(shape.offset >= directory_size, "Invalid Sled Storm shape offset");
    const auto header = shape.offset - directory_size;
    require(data.text(header, 4) == "SHPS" && data.le(header + 8) == 1 && data.le(header + 20) == directory_size,
            "Invalid Sled Storm shape bank");
    const auto bank_size = data.le(header + 4);
    data.range(header, bank_size);
    const Bytes bank{data.data.subspan(header, bank_size)};
    const auto type = bank.le(directory_size, 1), size = bank.le(directory_size + 1, 3);
    const auto width = bank.le(directory_size + 4, 2), height = bank.le(directory_size + 6, 2);
    const auto flags = bank.le(directory_size + 12);
    require((type == 1 || type == 2) && (flags == 0 || (flags == 8192 && type == 2)) && width && height &&
                width <= 1024 && height <= 1024,
            "Unsupported Sled Storm indexed texture");
    const auto pixels = std::size_t(width) * height;
    require(size >= 16 + (type == 1 ? (pixels + 1) / 2 : pixels), "Truncated Sled Storm indexed pixels");
    const auto clut = directory_size + size;
    const auto count = bank.le(clut + 4, 2), clut_size = bank.le(clut + 1, 3);
    const auto clut_flags = bank.le(clut + 12);
    // A short 8-bit CLUT may store fewer than 256 colours. The encoded chunk
    // includes the padding needed by the interleaved hardware order.
    require(bank.le(clut, 1) == 33 && count && count <= (type == 1 ? 16u : 256u) && clut_size >= 16 + count * 4 &&
                (clut_flags == 0 || clut_flags == 8192),
            "Invalid Sled Storm texture palette");
    bank.range(clut, clut_size);

    Image result{name, width, height, std::vector<std::uint8_t>(pixels * 4)};
    for (unsigned y = 0; y < height; ++y) {
        for (unsigned x = 0; x < width; ++x) {
            const auto p = std::size_t(y) * width + x;
            auto source = p;
            if (flags && count > 1) {
                // GS column order for a PSMT8 upload stored as PSMCT32.
                const auto block = (y & ~15u) * width + (x & ~15u) * 2;
                const auto swap = (((y + 2) >> 2) & 1) * 4;
                const auto row = (((y & ~3u) >> 1) + (y & 1)) & 7;
                source = block + row * width * 2 + ((x + swap) & 7) * 4 + ((y >> 1) & 1) + ((x >> 2) & 2);
            }
            require(source < pixels, "Sled Storm texture pixel address out of range");
            const auto packed = bank.le(directory_size + 16 + (type == 1 ? source / 2 : source), 1);
            const auto index = type == 1 ? (packed >> (4 * (source % 2))) & 15 : packed;
            const auto entry = clut_flags ? (index & 0xe7u) | ((index & 8) << 1) | ((index & 16) >> 1) : index;
            require(index < count && 16 + 4 * (entry + 1) <= clut_size, "Sled Storm palette index out of range");
            const auto rgba = bank.data.subspan(clut + 16 + entry * 4, 4);
            for (unsigned c = 0; c < 3; ++c)
                result.rgba[p * 4 + c] = rgba[c];
            result.rgba[p * 4 + 3] = static_cast<std::uint8_t>(std::min(255, int(rgba[3]) * 2));
        }
    }
    return result;
}

ArtBank write_art(const TrackObject& object, const std::string& prefix, const std::filesystem::path& out,
                  const ImportCancel& cancel, std::string_view only = {}) {
    constexpr std::string_view label = "__Shape::shape_";
    ArtBank result;
    for (const auto& symbol : object.symbols) {
        if (symbol.section != 1 || !symbol.name.starts_with(label))
            continue;
        check_cancel(cancel);
        const auto key = upper(std::string(symbol.name.substr(label.size())));
        if (!only.empty() && key != only)
            continue;
        require(key.size() == 4 &&
                    std::ranges::all_of(
                        key, [](char c) { return (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9') || c == '_'; }) &&
                    !result.contains(key) && result.size() < 512,
                "Invalid Sled Storm shape name");
        const auto texture = prefix + key + ".png";
        const auto image = decode_shape(object.data, symbol, texture);
        bool transparent = false, fractional = false;
        for (std::size_t p = 3; p < image.rgba.size(); p += 4) {
            transparent |= image.rgba[p] < 255;
            fractional |= image.rgba[p] > 0 && image.rgba[p] < 255;
        }
        write_png(out / texture, image);
        result.emplace(key, Art{texture, fractional ? "blend" : transparent ? "cutout" : "opaque"});
    }
    return result;
}

struct Upload {
    std::size_t offset{};
    unsigned format{}, count{};
};

using Uploads = std::map<unsigned, Upload>;

Uploads uploads(Bytes data, std::size_t start, std::size_t end) {
    Uploads result;
    for (auto p = start; p < end;) {
        const auto command = data.le(p);
        const auto format = (command >> 24) & 127;
        const auto count = (command >> 16) & 255;
        unsigned length = 0;
        if (format >= 0x60) {
            const auto element_bytes = 4u >> (format & 3u);
            require(count && element_bytes, "Unsupported Sled Storm vertex upload");
            length = count * element_bytes * (1 + ((format >> 2) & 3));
            result.emplace(command & 1023, Upload{p + 4, format, count});
        } else if (format == 0x20)
            length = 4;
        else if (format == 0x30 || format == 0x31)
            length = 16;
        require(length <= end - p - 4, "Truncated Sled Storm vertex upload");
        p += 4 + ((length + 3) & ~3u);
    }
    return result;
}

const Upload& upload(const Uploads& rows, unsigned address, unsigned format, unsigned count) {
    const auto found = rows.find(address);
    require(found != rows.end() && found->second.format == format && found->second.count == count,
            "Invalid Sled Storm geometry stream");
    return found->second;
}

Uv fixed_uv(Bytes data, std::size_t p) { return {data.signed16(p) / 4096., data.signed16(p + 2) / 4096.}; }

struct Draw {
    std::size_t start, end, state;
};

std::vector<Draw> draws(const TrackObject& object) {
    std::vector<Draw> result;
    const auto data = object.data;
    for (const auto& rel : object.relocations) {
        const auto& symbol = object.symbols[rel.symbol];
        // A relocated DMA END tag points at the inline DMA NEXT tag and its VIF uploads.
        if (symbol.section != 1 || rel.at < 4 || data.le(rel.at - 4) != 0x50000000)
            continue;
        const auto start = symbol.offset + data.le(rel.at);
        require(start % 16 == 0 && start < rel.at, "Invalid Sled Storm draw reference");
        const auto tag = data.le(start);
        if ((tag & 0xffff0000) != 0x60000000)
            continue;
        const auto end = start + 16 + 16 * (tag & 65535);
        require(end == rel.at - 4 || end + 16 == rel.at - 4, "Invalid Sled Storm draw extent");
        result.push_back({start, end, rel.at});
    }
    require(result.size() <= 20000, "Sled Storm draw count exceeds limit");
    std::ranges::sort(result, {}, &Draw::start);
    return result;
}

struct DrawState {
    std::string texture;
    bool triangle_list{};
};

void update_state(const TrackObject& object, std::size_t state, DrawState& result) {
    const auto data = object.data;
    const auto begin = std::ranges::lower_bound(object.relocations, state + 4, {}, &Relocation::at);
    // Each wrapper terminates with a VIF MSCAL followed by a pointer back to
    // its DMA END tag. Draws can inherit the last TAR bind.
    bool bound = false;
    for (auto it = begin; it != object.relocations.end() && it->at < state + 512; ++it) {
        const auto& symbol = object.symbols[it->symbol];
        if (symbol.section == 1) {
            const auto target = symbol.offset + data.le(it->at);
            const auto command = data.le(it->at - 4);
            if (command == 0x03000002 && target == state - 4)
                return;
            if (command == 0x12 && !bound) {
                result.texture = upper(data.text(target + 4, 4));
                bound = true;
            }
        } else if (symbol.section == 0 && symbol.name.starts_with("gifstate_")) {
            result.triangle_list = symbol.name.starts_with("gifstate_trimesh");
        }
    }
    throw std::runtime_error("Sled Storm draw wrapper has no terminator");
}

struct Vertex {
    Vec3 position;
    Uv uv;
    unsigned color;
};

struct Mesh {
    std::vector<Vertex> vertices;
    std::vector<std::array<unsigned, 3>> faces;
};

using Parts = std::map<std::string, Mesh>;
using Cell = std::pair<int, int>;
using Scene = std::map<Cell, Parts>;

void triangle(Mesh& mesh, unsigned a, unsigned b, unsigned c) {
    const auto p = mesh.vertices[a].position, q = mesh.vertices[b].position, r = mesh.vertices[c].position;
    if (length(cross(q - p, r - p)) > 1e-8)
        mesh.faces.push_back({a, b, c});
}

void polygon_packet(Mesh& mesh, Bytes data, const Uploads& rows, const std::optional<Quantization>& quant, bool list,
                    bool specular) {
    const bool instance = rows.contains(115) || rows.contains(36);
    const unsigned pos = instance ? (rows.contains(115) ? 115 : 36) : !quant ? 22 : specular ? 42 : 23;
    const unsigned uv = instance ? (pos == 115 ? 163 : 108) : !quant ? 98 : specular ? 102 : 95;
    const unsigned rgb = instance ? (pos == 115 ? 259 : 252) : !quant ? 174 : specular ? 162 : 167;
    const auto count = rows.at(pos).count;
    require(count >= 3 && count <= 76, "Invalid Sled Storm polygon vertex count");
    const auto positions = upload(rows, pos, instance ? 0x78 : quant ? 0x79 : 0x6c, count).offset;
    const auto coords = upload(rows, uv, instance ? 0x74 : quant ? 0x75 : 0x6c, count).offset;
    const auto colors = upload(rows, rgb, 0x6e, instance ? 1 : count).offset;
    unsigned instance_color = 0;
    if (instance) {
        // Lit single-colour packets carry separate light-dependent and constant RGB terms.
        // Bake their sum at neutral illumination for the shared vertex-colour format.
        const auto constant = upload(rows, rgb + 1, 0x6e, 1).offset;
        instance_color = data.le(constant) & 0xff000000;
        for (unsigned channel = 0; channel < 3; ++channel) {
            const auto value = std::min(255u, data.le(colors + channel, 1) + data.le(constant + channel, 1));
            instance_color |= value << (channel * 8);
        }
    }
    const auto base = static_cast<unsigned>(mesh.vertices.size());
    for (unsigned i = 0; i < count; ++i) {
        const auto p = instance ? point(data, positions + i * 12)
                       : quant  ? quant->decode(data, positions + i * 6)
                                : point(data, positions + i * 16) * 100000.;
        const auto tex_at = coords + i * (instance ? 8 : 16);
        const auto tex = quant ? fixed_uv(data, coords + i * 4) : Uv{data.number(tex_at), data.number(tex_at + 4)};
        mesh.vertices.push_back({p, tex, instance ? instance_color : data.le(colors + i * 4)});
    }
    std::array<unsigned, 12> restarts{};
    for (unsigned i = 0; i < 3; ++i) {
        const auto offset = upload(rows, pos - 3 + i, 0x6e, 1).offset;
        std::copy_n(data.data.begin() + static_cast<std::ptrdiff_t>(offset), 4, restarts.begin() + i * 4);
    }
    // A packet can inherit GIF state through another draw wrapper. Explicit
    // restart data or a count that is not divisible by three identifies a strip.
    if (list && count % 3 == 0 && std::ranges::all_of(restarts, [](unsigned value) { return value == 0; })) {
        for (unsigned i = 0; i < count; i += 3)
            triangle(mesh, base + i, base + i + 1, base + i + 2);
        return;
    }

    // The three VU header vectors hold byte offsets into the GIF registers.
    // Three registers per output vertex convert a restart offset to a vertex index.
    unsigned first = 0;
    const auto strip = [&](unsigned end) {
        require(end >= first + 3 && end <= count, "Invalid Sled Storm triangle strip");
        for (unsigned i = first + 2; i < end; ++i) {
            const auto swap = (i - first) % 2;
            triangle(mesh, base + i - 2 + swap, base + i - 1 - swap, base + i);
        }
        first = end;
    };
    for (auto value : restarts) {
        if (!value)
            continue;
        require(value % 3 == 0, "Invalid Sled Storm strip restart");
        strip(value / 3);
    }
    strip(count);
}

TileMaterial tile_material(Bytes data, const Uploads& rows, const std::string& path, bool water) {
    const auto tex = water ? upload(rows, 186, 0x75, 81).offset : upload(rows, 177, 0x75, 4).offset;
    TileMaterial tile{path, {}};
    const auto at = [&](unsigned row, unsigned col) {
        if (water)
            return fixed_uv(data, tex + 4 * (terrain_rows[row] * 9 + col));
        const double u = row / 8., v = col / 8.;
        const std::array weights{(1 - u) * (1 - v), (1 - u) * v, u * (1 - v), u * v};
        Uv uv{};
        for (unsigned i = 0; i < 4; ++i) {
            const auto corner = fixed_uv(data, tex + i * 4);
            for (unsigned axis = 0; axis < 2; ++axis)
                uv[axis] += corner[axis] * weights[i];
        }
        return uv;
    };
    for (unsigned r : {0u, 4u})
        for (unsigned c : {0u, 4u})
            tile.uv[r / 2 + c / 4] = {at(r, c), at(r + 4, c), at(r, c + 4), at(r + 4, c + 4)};
    return tile;
}

std::string base64(std::span<const std::uint8_t> bytes) {
    constexpr std::string_view alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    std::string result;
    result.reserve((bytes.size() + 2) / 3 * 4);
    for (std::size_t i = 0; i < bytes.size(); i += 3) {
        const auto remaining = bytes.size() - i;
        unsigned bits = unsigned(bytes[i]) << 16;
        if (remaining > 1)
            bits |= unsigned(bytes[i + 1]) << 8;
        if (remaining > 2)
            bits |= bytes[i + 2];
        result += alphabet[bits >> 18];
        result += alphabet[(bits >> 12) & 63];
        result += remaining > 1 ? alphabet[(bits >> 6) & 63] : '=';
        result += remaining > 2 ? alphabet[bits & 63] : '=';
    }
    return result;
}

void mesh_file(const std::filesystem::path& path, const Mesh& mesh, Vec3 origin, std::vector<std::uint8_t>& light) {
    std::ostringstream obj;
    obj << std::setprecision(10);
    for (const auto& v : mesh.vertices) {
        const auto p = raw(v.position - origin);
        obj << "v " << p[0] << ' ' << p[1] << ' ' << p[2] << '\n';
        obj << "vt " << v.uv[0] << ' ' << 1 - v.uv[1] << '\n';
        const unsigned rgb5 = ((v.color >> 3) & 31) | ((v.color >> 6) & 992) | ((v.color >> 9) & 31744);
        light.push_back(static_cast<std::uint8_t>(rgb5));
        light.push_back(static_cast<std::uint8_t>((rgb5 >> 8) | 128));
    }
    for (const auto& f : mesh.faces) {
        obj << 'f';
        for (auto v : f)
            obj << ' ' << v + 1 << '/' << v + 1;
        obj << '\n';
    }
    save(path, obj.str());
}

constexpr double cell_width = 128.;

Json write_parts(const Parts& parts, const ArtBank& art, const std::filesystem::path& out, std::size_t model,
                 Vec3 origin, bool sky, Json& materials, std::map<std::string, unsigned>& ids,
                 std::vector<std::uint8_t>& lights, std::size_t& triangles, const ImportCancel& cancel) {
    Json meshes = Json::array();
    for (const auto& [key, mesh] : parts) {
        check_cancel(cancel);
        if (mesh.faces.empty())
            continue;
        const auto [id, added] = ids.emplace(key, static_cast<unsigned>(materials.size()));
        if (added) {
            const auto it = art.find(key);
            const auto alpha = it == art.end() ? "opaque" : it->second.alpha;
            materials.push_back({{"TexturePath", key}, {"AlphaMode", alpha}, {"RepeatTexture", !sky}});
        }
        const auto name = "sled-storm-" + std::to_string(model) + "-" + std::to_string(id->second) + ".obj";
        Json part{{"MeshPath", name}, {"MaterialID", id->second}};
        if (!sky)
            part["VertexLightingBase"] = lights.size() / 2;
        mesh_file(out / "Meshes" / name, mesh, origin, lights);
        meshes.push_back(std::move(part));
        triangles += mesh.faces.size();
    }
    return meshes;
}

std::array<double, 16> instance_transform(Bytes data, std::size_t at) {
    const auto orient = [](Vec3 p) { return std::array<double, 3>{p.x, -p.z, p.y}; };
    const auto x = orient(point(data, at)), y = orient(point(data, at + 32) * -1), z = orient(point(data, at + 16));
    const auto p = raw(point(data, at + 48));
    return {x[0], x[1], x[2], 0, y[0], y[1], y[2], 0, z[0], z[1], z[2], 0, p[0], p[1], p[2], 1};
}

void write_animated_scenery(Bytes route, const SceneryModels& assets, const std::filesystem::path& out, Json& models,
                            Json& instances, Json& materials, std::map<std::string, unsigned>& ids, Visuals& report,
                            const ImportCancel& cancel) {
    if (assets.empty())
        return;
    constexpr unsigned model_stride = 72, instance_stride = 220, max_frames = 8;
    const auto model_count = route.le(56), model_start = route.le(60), instance_count = route.le(64),
               instance_start = route.le(68);
    require(model_count <= 256 && instance_count <= 4096, "Invalid Sled Storm scenery tables");
    route.range(model_start, model_count * model_stride);
    route.range(instance_start, instance_count * instance_stride);
    std::filesystem::create_directories(out / "Meshes");

    struct Model {
        std::size_t id{};
        std::string name, lights;
    };

    std::map<unsigned, Model> imported;
    const auto load = [&](unsigned source) -> const Model& {
        require(source < model_count, "Invalid Sled Storm scenery model index");
        auto [it, fresh] = imported.try_emplace(source);
        auto& result = it->second;
        if (!fresh)
            return result;
        auto name = route.text(model_start + source * model_stride, 32);
        name.resize(std::min(name.size(), name.find('\0')));
        result.name = upper(std::move(name));
        const auto asset = assets.find(result.name);
        require(asset != assets.end(), "Missing Sled Storm scenery frame model");
        const TrackObject object(Bytes{asset->second});
        const auto art = write_art(object, "sled-model-" + std::to_string(source) + "-", out / "Textures", cancel);
        report.textures += art.size();
        ArtBank by_path;
        for (const auto& [_, texture] : art)
            by_path.emplace(texture.path, texture);
        Parts parts;
        DrawState state;
        for (const auto& draw : draws(object)) {
            check_cancel(cancel);
            update_state(object, draw.state, state);
            const auto rows = uploads(object.data, draw.start + 16, draw.end);
            require(rows.contains(115) || rows.contains(36), "Unsupported Sled Storm scenery frame packet");
            const auto texture = art.find(state.texture);
            const auto path = texture == art.end() ? neutral_texture : texture->second.path;
            if (texture == art.end() && state.texture != "____")
                ++report.unresolved_materials;
            polygon_packet(parts[path], object.data, rows, std::nullopt, state.triangle_list, false);
        }
        std::vector<std::uint8_t> lights;
        result.id = models.size();
        auto meshes = write_parts(parts, by_path, out, result.id, {}, false, materials, ids, lights,
                                  report.scenery_triangles, cancel);
        result.lights = base64(lights);
        models.push_back({{"ModelName", result.name}, {"ModelObjects", {{{"ParentID", -1}, {"MeshData", meshes}}}}});
        return result;
    };
    for (unsigned i = 0; i < instance_count; ++i) {
        check_cancel(cancel);
        const auto at = instance_start + i * instance_stride;
        const auto count = route.le(at + 120);
        if (count < 2)
            continue;
        require(count <= max_frames, "Invalid Sled Storm scenery frame count");
        const auto period = route.number(at + 112), offset = route.number(at + 116);
        require(period > 0 && period <= 120 && offset >= 0, "Invalid Sled Storm scenery cycle");
        const auto phase = std::fmod(offset, period);
        const auto transform = instance_transform(route, at);
        for (unsigned j = 0; j < count; ++j) {
            const auto start = route.number(at + 156 + j * 4), end = route.number(at + 188 + j * 4);
            require(start >= 0 && start < end && end <= period + 1e-5, "Invalid Sled Storm scenery frame window");
            const auto& model = load(route.le(at + 124 + j * 4));
            instances.push_back({{"InstanceName", model.name + " " + std::to_string(i + 1)},
                                 {"ModelID", model.id},
                                 {"TransformMatrix", transform},
                                 {"Visable", true},
                                 {"CollsionMode", 0},
                                 {"PlayerCollision", false},
                                 {"VertexLighting", model.lights},
                                 {"VisibilityCycle", {period, phase, start, std::min(period, end)}}});
        }
        ++report.animated_placements;
    }
}

std::size_t write_scene(const Scene& scene, const ArtBank& art, const std::filesystem::path& out, bool sky,
                        const ImportCancel& cancel, Bytes route = {}, const SceneryModels* scenery_models = nullptr,
                        Visuals* report = nullptr) {
    if (!scene.empty())
        std::filesystem::create_directories(out / "Meshes");
    Json models = Json::array(), instances = Json::array(), materials = Json::array();
    std::map<std::string, unsigned> ids;
    std::size_t triangles = 0;
    for (const auto& [cell, parts] : scene) {
        const auto origin = Vec3{cell.first * cell_width, 0, cell.second * cell_width};
        std::vector<std::uint8_t> lights;
        auto meshes =
            write_parts(parts, art, out, models.size(), origin, sky, materials, ids, lights, triangles, cancel);
        if (meshes.empty())
            continue;
        const auto name = sky ? "Sled Storm backdrop" : "Sled Storm scenery " + std::to_string(models.size() + 1);
        if (!sky)
            instances.push_back({{"InstanceName", name},
                                 {"ModelID", models.size()},
                                 {"Location", raw(origin)},
                                 {"Rotation", {0, 0, 0, 1}},
                                 {"Scale", {1, 1, 1}},
                                 {"Visable", true},
                                 {"CollsionMode", 0},
                                 {"PlayerCollision", false},
                                 {"VertexLighting", base64(lights)}});
        models.push_back({{"ModelName", name}, {"ModelObjects", {{{"ParentID", -1}, {"MeshData", meshes}}}}});
    }
    if (scenery_models) {
        report->scenery_triangles = triangles;
        write_animated_scenery(route, *scenery_models, out, models, instances, materials, ids, *report, cancel);
        triangles = report->scenery_triangles;
    }
    save(out / "Materials.json", Json{{"Materials", materials}}.dump());
    save(out / "Models.json", Json{{"Models", models}}.dump());
    save(out / "Instances.json", Json{{"Instances", instances}}.dump());
    return triangles;
}

void collect(const TrackObject& object, const ArtBank& art, Visuals& visuals, Scene& scene, bool backdrop,
             const ImportCancel& cancel) {
    const auto data = object.data;
    const auto quant = object.quantization();
    require(backdrop || quant.has_value(), "Sled Storm track object has no terrain scale");
    DrawState state;
    for (const auto& draw : draws(object)) {
        check_cancel(cancel);
        update_state(object, draw.state, state);
        const auto rows = uploads(data, draw.start + 16, draw.end);
        const auto texture = art.find(state.texture);
        const auto path = texture == art.end() ? neutral_texture : texture->second.path;
        require(!backdrop || texture != art.end(), "Sled Storm backdrop references a missing texture");
        if (texture == art.end() && state.texture != "____")
            ++visuals.unresolved_materials;

        const bool water = rows.contains(186);
        if (rows.contains(13) || water) {
            const auto positions = upload(rows, water ? 22 : 13, 0x79, 82).offset;
            visuals.tiles.emplace(object.data_offset + positions, tile_material(data, rows, path, water));
            continue;
        }

        const bool specular = rows.contains(222);
        Cell cell{};
        if (!backdrop) {
            const auto positions = rows.at(specular ? 42 : 23).offset;
            const auto p = quant->decode(data, positions);
            cell = {static_cast<int>(std::floor(p.x / cell_width)), static_cast<int>(std::floor(p.z / cell_width))};
        }
        auto& mesh = scene[cell][path];
        polygon_packet(mesh, data, rows, quant, state.triangle_list, specular);
    }
}
} // namespace

void write_flare_texture(const TrackObject& sky, const std::filesystem::path& output) {
    const auto symbol = std::ranges::find(sky.symbols, "__Shape::shape_SFLR", &Symbol::name);
    require(symbol != sky.symbols.end() && symbol->section == 1, "Missing Sled Storm flare texture");
    auto image = decode_shape(sky.data, *symbol, flare_texture);
    write_png(output / "Textures" / flare_texture, image);
}

Visuals write_visuals(const TrackObject& track, const TrackObject& dome, Bytes horizon, Bytes route,
                      const SceneryModels& scenery_models, const TrackObject* shared_art, std::string_view course,
                      const std::filesystem::path& output, const ImportCancel& cancel) {
    Visuals result;
    const auto textures = output / "Textures";
    std::filesystem::create_directory(textures);
    write_png(textures / neutral_texture, Image{neutral_texture, 1, 1, {255, 255, 255, 255}});
    auto track_art = write_art(track, "sled-storm-", textures, cancel);
    if (shared_art && !track_art.contains("CIRA"))
        track_art.merge(write_art(*shared_art, "sled-storm-", textures, cancel, "CIRA"));
    result.textures = track_art.size();
    if (course == "TRACK02") {
        for (const auto& [missing, nearby] : {std::pair{"TOWN", "SNOW"}, std::pair{"COCB", "COGU"}})
            if (const auto found = track_art.find(nearby); found != track_art.end() && !track_art.contains(missing)) {
                track_art.emplace(missing, found->second);
                result.material_substitutions.emplace(missing, nearby);
            }
    }
    ArtBank materials;
    for (const auto& [_, art] : track_art)
        materials.emplace(art.path, art);
    Scene scenery;
    collect(track, track_art, result, scenery, false, cancel);
    result.scenery_triangles = write_scene(scenery, materials, output, false, cancel, route, &scenery_models, &result);

    const auto root = output / "Skybox";
    std::filesystem::create_directories(root / "Textures");
    const TrackObject ring(horizon);
    const auto skies = write_art(dome, "sled-backdrop-dome-", root / "Textures", cancel);
    const auto surrounds = write_art(ring, "sled-backdrop-horizon-", root / "Textures", cancel);
    Scene backdrop;
    collect(dome, skies, result, backdrop, true, cancel);
    collect(ring, surrounds, result, backdrop, true, cancel);
    materials.clear();
    for (const auto* bank : {&skies, &surrounds})
        for (const auto& [_, art] : *bank)
            materials.emplace(art.path, art);
    result.sky_triangles = write_scene(backdrop, materials, root, true, cancel);
    require(result.sky_triangles > 0, "Sled Storm backdrop has no triangles");
    result.textures += skies.size() + surrounds.size();
    return result;
}
} // namespace openslope::import_detail::sled_storm
