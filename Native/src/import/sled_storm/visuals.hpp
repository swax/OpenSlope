#pragma once
#include "import/shared.hpp"
#include "openslope/math.hpp"
#include <array>
#include <map>
#include <optional>

namespace openslope::import_detail::sled_storm {
using Uv = std::array<double, 2>;
using UvCorners = std::array<Uv, 4>;

struct TileMaterial {
    std::string texture;
    std::array<UvCorners, 4> uv;
};

inline constexpr std::array terrain_rows{0, 2, 4, 6, 8, 7, 5, 3, 1};

struct Visuals {
    std::map<std::size_t, TileMaterial> tiles;
    std::size_t textures{}, scenery_triangles{}, sky_triangles{}, unresolved_materials{};
};

struct Quantization {
    Vec3 scale, offset;
    Vec3 decode(Bytes bytes, std::size_t at) const;
};

struct Symbol {
    std::string_view name;
    std::size_t offset;
    unsigned section;
};

struct Relocation {
    std::size_t at, symbol;
};

struct TrackObject {
    Bytes data;
    std::size_t data_offset{};
    std::vector<Symbol> symbols;
    std::vector<Relocation> relocations;

    explicit TrackObject(Bytes bytes);
    std::optional<Quantization> quantization() const;
};

void require(bool condition, const char* message);
Vec3 point(Bytes bytes, std::size_t at);
std::array<double, 3> raw(Vec3 p);

Visuals write_visuals(const TrackObject& track, Bytes sky, Bytes horizon, const std::filesystem::path& output,
                      const ImportCancel& cancel);
} // namespace openslope::import_detail::sled_storm
