using Newtonsoft.Json.Linq;
using Snowknife.Services;

namespace Snowknife.Repack;

/// <summary>Edits to existing native placements. Retaining row ordinals keeps SSF, ADL and LTG joins intact.</summary>
internal sealed class ReferenceRevision
{
    private readonly JArray edits;
    private readonly JObject effectTargets;
    private readonly bool sunChanged;
    public readonly Dictionary<int, bool> Moved = []; // true when rotation or scale changed
    public readonly HashSet<int> Hidden = [];
    public readonly Dictionary<string, int> EffectTargets = new(StringComparer.Ordinal);
    public bool RemovedSound { get; private set; }

    private ReferenceRevision(JArray edits, JObject effectTargets, bool sunChanged)
    {
        this.edits = edits;
        this.effectTargets = effectTargets;
        this.sunChanged = sunChanged;
    }

    public static ReferenceRevision? Load(string directory, string slot)
    {
        string file = Path.Combine(directory, "ReferenceRevision.json");
        if (!File.Exists(file)) return null;
        var revision = JObject.Parse(File.ReadAllText(file));
        if (!string.Equals((string?)revision["slot"], slot, StringComparison.OrdinalIgnoreCase))
            throw new InvalidDataException($"This revision requires its original course slot ({revision["slot"]}).");
        return new ReferenceRevision(revision["instances"] as JArray
            ?? throw new InvalidDataException("The revision is missing its instance edits."),
            revision["effectTargets"] as JObject ?? new JObject(), (bool?)revision["sunChanged"] ?? true);
    }

    public void OverlayLights(string authoredPath, string targetPath)
    {
        var authored = JObject.Parse(File.ReadAllText(authoredPath))["Lights"] as JArray
            ?? throw new InvalidDataException("The authored lighting is missing its light list.");
        var donor = File.Exists(targetPath) ? JObject.Parse(File.ReadAllText(targetPath)) : new JObject();
        var rows = donor["Lights"] as JArray;
        if (rows == null) donor["Lights"] = rows = new JArray();
        foreach (var light in authored.OfType<JObject>())
        {
            int? type = (int?)light["Type"];
            if (type is 0 or 3)
            {
                if (!sunChanged) continue;
                var existing = rows.OfType<JObject>().FirstOrDefault(row => (int?)row["Type"] == type);
                if (existing != null)
                {
                    foreach (string field in new[] { "Colour", "Direction", "Position", "LowestXYZ", "HighestXYZ" })
                        if (light[field] is { } value) existing[field] = value.DeepClone();
                    continue;
                }
            }
            rows.Add(light.DeepClone());
        }
        File.WriteAllText(targetPath, donor.ToString(Newtonsoft.Json.Formatting.None));
    }

    public void Apply(string work)
    {
        if (edits.Count == 0 && effectTargets.Count == 0) return;
        string file = Path.Combine(work, "Instances.json");
        var source = JObject.Parse(File.ReadAllText(file));
        var rows = (JArray)source["Instances"]!;
        var seen = new HashSet<int>();
        foreach (var edit in edits)
        {
            int index = (int?)edit["index"] ?? -1;
            if (!seen.Add(index) || Match(rows, index, edit) is not { } row)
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
        foreach (var target in effectTargets.Properties())
        {
            int index = (int?)target.Value["index"] ?? -1;
            if (Hidden.Contains(index) || Match(rows, index, target.Value) == null)
                throw new InvalidDataException($"Revision effect target {target.Name} does not match a retained source instance.");
            EffectTargets.Add(target.Name, index);
        }
        if (edits.Count > 0) File.WriteAllText(file, source.ToString(Newtonsoft.Json.Formatting.None));
    }

    private static JObject? Match(JArray rows, int index, JToken identity) =>
        index >= 0 && index < rows.Count && rows[index] is JObject row &&
        (string?)row["InstanceName"] == (string?)identity["name"] && (int?)row["ModelID"] == (int?)identity["model"]
            ? row : null;
}
