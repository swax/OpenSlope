#include "audio.hpp"
#include "import/containers/disc.hpp"
#include "import/music_assignment.hpp"
#include "import/music_cache.hpp"
#include "import/strings.hpp"
#include "openslope/audio_data.hpp"
#include "openslope/music.hpp"
#include "visuals.hpp"
#include <fstream>

namespace openslope::import_detail::sled_storm {
namespace {
using Json = nlohmann::json;
using Files = std::map<std::string, Extent>;
constexpr auto mib = 1024 * 1024;

Files directory(const DiscInput& disc, std::string_view name) {
    const Iso iso(disc);
    for (const auto& child : iso.children(iso.find(""))) {
        if (!child.directory || upper(child.name) != name)
            continue;
        Files files;
        for (const auto& entry : iso.children(child))
            if (!entry.directory)
                require(files.emplace(upper(entry.name), entry).second, "Duplicate Sled Storm audio file");
        return files;
    }
    return {};
}

std::vector<std::uint8_t> read(const DiscInput& disc, const Files& files, const std::string& name, std::size_t limit) {
    const auto file = files.find(name);
    require(file != files.end() && file->second.size && file->second.size <= limit,
            "Missing or oversized Sled Storm audio file");
    return disc.read(file->second.offset, static_cast<std::size_t>(file->second.size));
}

void save(const std::filesystem::path& path, const Json& value) {
    std::ofstream file(path, std::ios::binary);
    file << value << '\n';
    require(bool(file), "Cannot write Sled Storm audio metadata");
}

void convert_song(Bytes mpf, Bytes mus, Bytes overdub, const std::string& id, const std::filesystem::path& folder,
                  const ImportCancel& cancel) {
    auto graph = MusicGraph::decode(mpf.data, 2);
    require(graph.tracks == 2 && graph.samples.size() >= 2, "Invalid Sled Storm race music tracks");
    const auto sample_start = mpf.data.size() - graph.samples.size() * 8;
    const auto streamed = graph.samples.size() - 1;
    // Track zero addresses SCHl offsets, track one addresses a segmented RAM
    // cue beginning at BNKl slot zero in the companion "O" file.
    require(mpf.le(sample_start - 8) * 4ull == sample_start &&
                mpf.le(sample_start - 4) * 4ull == sample_start + streamed * 8 && graph.samples.back().offset == 0,
            "Invalid Sled Storm music track pointers");
    require(std::filesystem::create_directory(folder), "Duplicate Sled Storm music directory");
    for (std::size_t i = 0; i < streamed; ++i) {
        check_cancel(cancel);
        auto& sample = graph.samples[i];
        const auto limit = i + 1 < streamed ? graph.samples[i + 1].offset : mus.data.size();
        require(sample.offset < limit && limit <= mus.data.size() && limit - sample.offset <= 2 * mib,
                "Invalid Sled Storm music segment extent");
        const auto decoded = decode_audio_stream(mus.data.first(limit), sample.offset);
        write_wave(folder / sample.wav, decoded.clip);
    }
    PcmClip cue;
    for (auto& part : decode_audio_bank(overdub.data).slots) {
        check_cancel(cancel);
        require(part && (cue.samples.empty() || (cue.channels == part->channels && cue.rate == part->rate)),
                "Invalid Sled Storm overdub format");
        cue.rate = part->rate;
        cue.channels = part->channels;
        cue.samples.insert(cue.samples.end(), part->samples.begin(), part->samples.end());
    }
    require(!cue.samples.empty(), "Empty Sled Storm overdub");
    write_wave(folder / graph.samples.back().wav, cue);
    graph.save(folder / "graph.json", "Sled Storm " + id, 0);
}

Bytes embedded_bank(Bytes bank) {
    require(bank.text(0, 2) == "AB" && bank.le(2, 2) == 8 && bank.le(4) == bank.data.size(),
            "Invalid Sled Storm ABK header");
    const auto offset = bank.le(28), size = bank.le(32);
    if (!offset && !size)
        return {};
    require(offset >= 56 && size > 0, "Invalid Sled Storm embedded bank extent");
    bank.range(offset, size);
    return {bank.data.subspan(offset, size)};
}

std::string slot_filename(unsigned index, std::string_view extension) {
    auto name = std::to_string(index);
    name.insert(0, 3 - name.size(), '0');
    return name + std::string(extension);
}

Json write_streams(const DiscInput& disc, const Files& files, const std::string& source, const std::string& name,
                   Bytes bank, const std::filesystem::path& output, const ImportCancel& cancel, std::uint64_t& bytes) {
    const auto data = read(disc, files, source, 16 * mib);
    const auto count = bank.le(26, 2), records = bank.le(52);
    require(count > 0 && count <= 64 && records >= 56, "Invalid Sled Storm AST table");
    bank.range(records, count * 12);
    const auto folder = output / "Audio/SFX" / name;
    std::filesystem::create_directories(folder);
    const auto write = [&](const std::string& file, const PcmClip& clip) {
        bytes += 44 + clip.samples.size() * 2;
        require(bytes <= 128 * mib, "Sled Storm course sounds exceed their decoded limit");
        write_wave(folder / file, clip);
    };
    Json clips = Json::array();
    std::size_t end = 0;
    for (unsigned i = 0; i < count; ++i) {
        check_cancel(cancel);
        const auto record = records + i * 12;
        const auto flags = bank.le(record), start = bank.le(record + 4), loop = bank.le(record + 8);
        require(start >= end && (flags >> 24) <= 1 && (((flags >> 24) == 1) == (loop != 0)),
                "Invalid Sled Storm AST stream entry");
        const auto file = slot_filename(i, ".wav");
        const auto clip = decode_audio_stream(data, start, AudioStreamMix::Stereo);
        end = clip.end;
        write(file, clip.clip);
        Json row{{"Slot", i},
                 {"Offset", start},
                 {"Clip", file},
                 {"Rate", clip.clip.rate},
                 {"Channels", clip.clip.channels},
                 {"Frames", clip.clip.frames()}};
        if (loop) {
            require(loop >= end, "Sled Storm AST loop overlaps its primary stream");
            const auto loop_file = slot_filename(i, ".loop.wav");
            const auto loop_clip = decode_audio_stream(data, loop, AudioStreamMix::Stereo);
            require(clip.clip.channels == loop_clip.clip.channels && clip.clip.rate == loop_clip.clip.rate,
                    "Inconsistent Sled Storm AST loop format");
            end = loop_clip.end;
            write(loop_file, loop_clip.clip);
            row["LoopOffset"] = loop;
            row["LoopClip"] = loop_file;
        }
        clips.push_back(std::move(row));
    }
    save(folder / "streams.json", {{"Source", "STREAM/" + source}, {"Clips", clips}});
    return {{"Bank", name}, {"Source", "STREAM/" + source}, {"Clips", clips.size()}};
}

Json sound_positions(Bytes route) {
    const auto count = route.le(72), start = route.le(76), end = route.le(84);
    Json rows = Json::array();
    if (!count)
        return rows;
    constexpr std::size_t stride = 36;
    require(count <= 4096 && start >= 112 && end >= start && end <= route.data.size() && count * stride <= end - start,
            "Invalid Sled Storm sound placement table");
    route.range(start, count * stride);
    for (unsigned i = 0; i < count; ++i) {
        const auto at = start + i * stride;
        const auto type = route.le(at + 12);
        Json row{{"Position", raw(point(route, at))}, {"Type", type}, {"Parameter", route.le(at + 16)}};
        if (type == 2) {
            auto label = route.text(at + 20, 16);
            if (const auto nul = label.find('\0'); nul != std::string::npos)
                label.resize(nul);
            require(valid_map_name(label), "Invalid Sled Storm sound placement name");
            row["Name"] = std::move(label);
        }
        rows.push_back(std::move(row));
    }
    return rows;
}
} // namespace

unsigned write_music(const DiscInput& disc, const std::string& course, const std::filesystem::path& output,
                     const ImportProgress& progress, const ImportCancel& cancel) {
    const auto files = directory(disc, "MUSIC");
    std::vector<std::string> catalogue;
    for (unsigned i = 1; i <= 7; ++i) {
        const auto id = "TUNE" + std::to_string(i);
        if (files.contains(id + ".MPF"))
            catalogue.push_back(id);
    }
    if (catalogue.empty())
        return 0;

    const auto assignment = assign_map_music(disc, course, catalogue.size(), cancel);
    const auto root = output / "Audio/Music";
    std::filesystem::create_directories(root);
    Json playlist = Json::array(), sources = Json::array();
    std::size_t bytes = 0;
    for (const auto index : assignment.indices) {
        check_cancel(cancel);
        const auto& id = catalogue[index];
        if (progress)
            progress("Preparing Sled Storm music: " + id);
        const auto graph_name = id + ".MPF", stream_name = id + "M.MUS", cue_name = id + "O.MUS";
        const auto graph = read(disc, files, graph_name, mib), stream = read(disc, files, stream_name, 32 * mib),
                   cue = read(disc, files, cue_name, mib);
        bytes += graph.size() + stream.size() + cue.size();
        require(bytes <= 64 * mib, "Sled Storm race music exceeds its source limit");
        const auto key = music_key("sled-storm-music-v1", id, {graph, stream, cue});
        const auto folder = root / id;
        cached_music(
            disc, key, folder, [&] { convert_song(Bytes{graph}, Bytes{stream}, Bytes{cue}, id, folder, cancel); },
            cancel);
        playlist.push_back(id);
        sources.push_back({{"Song", id}, {"Path", graph_name}, {"Stream", stream_name}, {"Overdub", cue_name}});
    }
    save(root / "playlist.json", playlist);
    save(root / "MusicImport.json", {{"Schema", "openslope-music-import/v1"},
                                     {"Game", "sled-storm"},
                                     {"Songs", sources},
                                     {"Assignment", assignment.metadata},
                                     {"OriginalMusicScheduling", "Deferred"}});
    return unsigned(playlist.size());
}

void write_sounds(const DiscInput& disc, const std::string& course, const SoundBanks& banks, Bytes route,
                  const std::filesystem::path& output, const ImportCancel& cancel) {
    const auto root = output / "Audio";
    std::filesystem::create_directories(root);
    save(root / "SoundIndex.json", {{"Schema", "openslope-sound-index/v1"},
                                    {"Level", course},
                                    {"Banks", Json::object()},
                                    {"CollisionEvents", Json::object()},
                                    {"RidingFallback", "ssx-tricky"},
                                    {"ResolverState", "Deferred"}});
    auto positions = sound_positions(route);
    if (banks.empty() && positions.empty())
        return;
    const auto files = directory(disc, "STREAM");
    std::filesystem::create_directories(root / "SFX");
    Json resident = Json::array(), streams = Json::array();
    std::uint64_t decoded_bytes = 0;
    const auto write_bank = [&](const std::string& name, Bytes abk, const std::string& source) {
        check_cancel(cancel);
        const auto bnk = embedded_bank(abk);
        if (!bnk.data.empty()) {
            const auto bank = decode_audio_bank(bnk.data);
            for (const auto& clip : bank.slots) {
                if (!clip)
                    continue;
                decoded_bytes += 44 + clip->samples.size() * 2;
                if (clip->loop_end)
                    decoded_bytes += 44 + (clip->loop_end - clip->loop_start) * clip->channels * 2;
            }
            require(decoded_bytes <= 128 * mib, "Sled Storm course sounds exceed their decoded limit");
            write_audio_bank(root / "SFX" / name, bank, [&] { check_cancel(cancel); });
            resident.push_back({{"Bank", name}, {"Source", source}, {"Slots", bank.slots.size()}});
        }
        return !bnk.data.empty();
    };
    for (const auto& [name, bytes] : banks) {
        const Bytes abk{bytes};
        const auto has_resident = write_bank(name, abk, "../AUDIO/" + name + ".ABK");
        if (!abk.le(26, 2))
            continue;
        // Resident and streamed effects have independent slot namespaces.
        streams.push_back(write_streams(disc, files, name + ".AST", has_resident ? name + "_STREAM" : name, abk, output,
                                        cancel, decoded_bytes));
        if (name == "WIND1" || name == "WIND2")
            save(root / "Environment.json",
                 {{"Schema", "openslope-environment-audio/v1"},
                  {"Bed", {{"Bank", name}, {"Slot", 0}, {"Clip", "Audio/SFX/" + name + "/000.wav"}, {"Volume", .15}}}});
    }
    for (const auto& file_entry : files) {
        const auto& file = file_entry.first;
        if (!file.starts_with("AS_") || !file.ends_with(".ABK"))
            continue;
        const auto name = file.substr(0, file.size() - 4);
        require(valid_map_name(name), "Invalid Sled Storm accessory sound bank name");
        const auto data = read(disc, files, file, mib);
        write_bank(name, Bytes{data}, "STREAM/" + file);
    }
    save(root / "SledStormAudio.json", {{"Schema", "openslope-sled-storm-audio/v1"},
                                        {"ResidentBanks", resident},
                                        {"StreamingBanks", streams},
                                        {"Placements", positions}});
}
} // namespace openslope::import_detail::sled_storm
