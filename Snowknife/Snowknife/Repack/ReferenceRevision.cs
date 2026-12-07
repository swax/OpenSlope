using Newtonsoft.Json.Linq;
using Snowknife.Services;

namespace Snowknife.Repack;

/// <summary>Edits to existing native placements. Retaining row ordinals keeps SSF, ADL and LTG joins intact.</summary>
internal sealed class ReferenceRevision
{
    private readonly JArray edits;
    public readonly Dictionary<int, bool> Moved = []; // true when rotation or scale changed
    public readonly HashSet<int> Hidden = [];
    public bool RemovedSound { get; private set; }

    private ReferenceRevision(JArray edits) => this.edits = edits;

    public static ReferenceRevision? Load(string directory, string slot)
    {
        string file = Path.Combine(directory, "ReferenceRevision.json");
        if (!File.Exists(file)) return null;
        var revision = JObject.Parse(File.ReadAllText(file));
        if (!string.Equals((string?)revision["slot"], slot, StringComparison.OrdinalIgnoreCase))
            throw new InvalidDataException($"This revision requires its original course slot ({revision["slot"]}).");
        return new ReferenceRevision(revision["instances"] as JArray
            ?? throw new InvalidDataException("The revision is missing its instance edits."));
    }

    public void Apply(string work)
    {
        if (edits.Count == 0) return;
        string file = Path.Combine(work, "Instances.json");
        var source = JObject.Parse(File.ReadAllText(file));
        var rows = (JArray)source["Instances"]!;
        var seen = new HashSet<int>();
        foreach (var edit in edits)
        {
            int index = (int?)edit["index"] ?? -1;
            if (index < 0 || index >= rows.Count || !seen.Add(index) || rows[index] is not JObject row
                || (string?)row["InstanceName"] != (string?)edit["name"] || (int?)row["ModelID"] != (int?)edit["model"])
                throw new InvalidDataException($"Revision instance {index} does not match the source disc.");
            if ((bool?)edit["hide"] == true)
            {
                RemovedSound |= (bool?)row["IncludeSound"] == true;
                RepackService.HideInstance(row);
                Hidden.Add(index);
                continue;
            }
            foreach (var field in new[] { "Location", "Rotation", "Scale" })
            {
                if (edit[field] is not { } value) continue;
                if (value is not JArray vector || vector.Count != (field == "Rotation" ? 4 : 3) ||
                    vector.Any(n => n.Type is not (JTokenType.Integer or JTokenType.Float) || !float.IsFinite((float)n)))
                    throw new InvalidDataException($"Invalid {field} for revision instance {index}.");
                row[field] = value.DeepClone();
            }
            Moved.Add(index, edit["Rotation"] != null || edit["Scale"] != null);
        }
        File.WriteAllText(file, source.ToString(Newtonsoft.Json.Formatting.None));
    }
}
