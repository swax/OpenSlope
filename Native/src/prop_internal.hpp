#pragma once
#include "openslope/props.hpp"
#include <nlohmann/json_fwd.hpp>

namespace openslope::prop_detail {
// Reuse the already validated instance table during import/runtime validation.
// Keep this JSON-dependent interface private to the core library.
std::vector<Transform> placements(const nlohmann::json& rows);

struct VisibilityCycle {
    double period, phase, start, end;
    bool visible(double seconds) const;
};

VisibilityCycle visibility_cycle(const nlohmann::json& value);
} // namespace openslope::prop_detail
