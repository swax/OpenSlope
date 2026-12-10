#pragma once
#include "import/shared.hpp"
#include <map>

namespace openslope::import_detail::sled_storm {
using SoundBanks = std::map<std::string, std::vector<std::uint8_t>>;

unsigned write_music(const DiscInput& disc, const std::string& course, const std::filesystem::path& output,
                     const ImportProgress& progress, const ImportCancel& cancel);
void write_sounds(const DiscInput& disc, const std::string& course, const SoundBanks& banks, Bytes route,
                  const std::filesystem::path& output, const ImportCancel& cancel);
} // namespace openslope::import_detail::sled_storm
