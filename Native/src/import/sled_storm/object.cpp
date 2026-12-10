#include "visuals.hpp"
#include <algorithm>
#include <cmath>

namespace openslope::import_detail::sled_storm {
void require(bool condition, const char* message) {
    if (!condition)
        throw std::runtime_error(message);
}

Vec3 point(Bytes bytes, std::size_t at) {
    const Vec3 value{bytes.number(at), bytes.number(at + 4), bytes.number(at + 8)};
    require(length(value) < 100000, "Sled Storm coordinates are out of range");
    return value;
}

std::array<double, 3> raw(Vec3 p) { return {p.x * 100, -p.z * 100, p.y * 100}; }

Vec3 Quantization::decode(Bytes bytes, std::size_t at) const {
    return offset +
           Vec3{scale.x * bytes.le(at, 2), scale.y * bytes.le(at + 2, 2), scale.z * bytes.le(at + 4, 2)} / 65535.;
}

TrackObject::TrackObject(Bytes bytes) {
    // ORD and ORL are consecutive slices of one relocatable ELF object. CMO stores the whole object.
    const auto table = bytes.le(32);
    const auto count = bytes.le(48, 2);
    require(bytes.text(0, 4) == "\x7f"
                                "ELF" &&
                bytes.le(4, 2) == 0x0101 && bytes.le(46, 2) == 40 && count > 1 && count <= 32,
            "Invalid Sled Storm track object");
    bytes.range(table, std::size_t(count) * 40);
    const auto section = [&](unsigned i) { return std::size_t(table) + 40 * i; };
    const auto entry = section(1);
    data_offset = bytes.le(entry + 16);
    const auto data_size = bytes.le(entry + 20);
    require(bytes.le(entry + 4) == 1 && data_offset >= 52, "Invalid Sled Storm data section");
    bytes.range(data_offset, data_size);
    data = Bytes{bytes.data.subspan(data_offset, data_size)};
    for (unsigned i = 2; i < count; ++i) {
        const auto sym = section(i);
        if (bytes.le(sym + 4) != 2)
            continue;
        const auto offset = bytes.le(sym + 16), size = bytes.le(sym + 20), strings_index = bytes.le(sym + 24);
        require(symbols.empty() && size && size % 16 == 0 && size / 16 <= 32768 && strings_index < count,
                "Invalid Sled Storm symbol table");
        bytes.range(offset, size);
        const auto strings = section(strings_index);
        const auto name_base = bytes.le(strings + 16), name_size = bytes.le(strings + 20);
        require(bytes.le(strings + 4) == 3, "Invalid Sled Storm string table");
        bytes.range(name_base, name_size);
        const auto names = std::string_view(reinterpret_cast<const char*>(bytes.data.data() + name_base), name_size);
        for (std::size_t p = offset, end = p + size; p < end; p += 16) {
            const auto name = bytes.le(p);
            require(name < names.size(), "Invalid Sled Storm symbol name");
            const auto end_name = names.find('\0', name);
            require(end_name != std::string_view::npos && end_name - name <= 512, "Invalid Sled Storm symbol name");
            const auto target = bytes.le(p + 14, 2);
            const auto value = bytes.le(p + 4);
            require(target != 1 || value <= data.data.size(), "Sled Storm data symbol out of range");
            symbols.push_back({names.substr(name, end_name - name), value, target});
        }
        for (unsigned j = 2; j < count; ++j) {
            const auto rel = section(j);
            if (bytes.le(rel + 4) != 9 || bytes.le(rel + 28) != 1)
                continue;
            const auto start = bytes.le(rel + 16), length = bytes.le(rel + 20);
            require(bytes.le(rel + 24) == i && length % 8 == 0 && length / 8 <= 120000,
                    "Invalid Sled Storm relocation table");
            bytes.range(start, length);
            for (std::size_t p = start, end = p + length; p < end; p += 8) {
                const auto at = bytes.le(p), info = bytes.le(p + 4);
                require((info & 255) == 2 && (info >> 8) < symbols.size(), "Invalid Sled Storm data relocation");
                data.range(at, 4);
                relocations.push_back({at, info >> 8});
            }
        }
    }
    require(!symbols.empty(), "Sled Storm track object has no symbol table");
    std::ranges::sort(relocations, {}, &Relocation::at);
}

std::optional<Quantization> TrackObject::quantization() const {
    for (const auto& symbol : symbols) {
        if (symbol.section != 1 || symbol.name != "__SCALEDATA::scale_offset")
            continue;
        const auto scale = point(data, symbol.offset), offset = point(data, symbol.offset + 12);
        require(scale.x > 0 && scale.y > 0 && scale.z > 0, "Invalid Sled Storm terrain scale");
        return Quantization{scale, offset};
    }
    return std::nullopt;
}
} // namespace openslope::import_detail::sled_storm
