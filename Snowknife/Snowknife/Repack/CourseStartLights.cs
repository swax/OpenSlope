using System.Text.RegularExpressions;
using Newtonsoft.Json.Linq;
using SSX_Library.FileHandlers.LevelFiles.Tricky.PS2;

namespace Snowknife.Repack;

internal static class CourseStartLights
{
    // Canonical props keep the retail model name after the export's instance prefix.
    private static readonly Regex Name = new(@"^(?:(?:Prop(?:Ghost)?|Model(?:Solid)?|Import(?:Solid)?)_\d+_)?Mdl_StartLights(?:_\d+)?$",
        RegexOptions.IgnoreCase | RegexOptions.CultureInvariant);

    public static int Retarget(SSFHandler course, string work, int donorCount)
    {
        var instances = (JArray)JObject.Parse(File.ReadAllText(Path.Combine(work, "Instances.json")))["Instances"]!;
        var models = (JArray)JObject.Parse(File.ReadAllText(Path.Combine(work, "Models.json")))["Models"]!;
        var materials = (JArray)JObject.Parse(File.ReadAllText(Path.Combine(work, "Materials.json")))["Materials"]!;
        return Retarget(course, instances, models, materials, donorCount);
    }

    internal static int Retarget(SSFHandler course, JArray instances, JArray models, JArray materials, int donorCount)
    {
        var countdown = course.Functions.FirstOrDefault(fn =>
            string.Equals(fn.FunctionName, "CountDownStart", StringComparison.OrdinalIgnoreCase));
        if (countdown.Effects == null) return 0;

        int[] originals = countdown.Effects.Where(effect => effect.MainType == 7 && effect.Instance.HasValue)
            .Select(effect => effect.Instance!.Value.InstanceIndex).Distinct()
            .Where(index => index >= 0 && index < donorCount && index < instances.Count &&
                (bool?)instances[index]["Visable"] == false && IsStartLight(instances[index])).Take(2).ToArray();
        if (originals.Length != 1) return 0;

        int[] replacements = Enumerable.Range(donorCount, instances.Count - donorCount)
            .Where(index => (bool?)instances[index]["Visable"] == true && (int?)instances[index]["LTGState"] != 2 &&
                IsStartLight(instances[index]) &&
                HasCountdownFrames(instances[index], models, materials)).Take(2).ToArray();
        if (replacements.Length != 1) return 0;

        int updated = 0;
        foreach (var fn in course.Functions)
        {
            if (!string.Equals(fn.FunctionName, "CountDownStart", StringComparison.OrdinalIgnoreCase) &&
                !string.Equals(fn.FunctionName, "HideStartGate", StringComparison.OrdinalIgnoreCase)) continue;
            for (int i = 0; i < fn.Effects.Count; i++)
            {
                var effect = fn.Effects[i];
                if (effect.MainType != 7 || effect.Instance is not { } node || node.InstanceIndex != originals[0])
                    continue;
                node.InstanceIndex = replacements[0];
                effect.Instance = node;
                fn.Effects[i] = effect;
                updated++;
            }
        }
        return updated;
    }

    private static bool IsStartLight(JToken instance) => Name.IsMatch((string?)instance["InstanceName"] ?? "");

    private static bool HasCountdownFrames(JToken instance, JArray models, JArray materials)
    {
        int index = (int?)instance["ModelID"] ?? -1;
        if (index < 0 || index >= models.Count || models[index]["ModelObjects"] is not JArray objects) return false;
        return objects.SelectMany(obj => obj["MeshData"] as JArray ?? [])
            .Select(mesh => (int?)mesh["MaterialID"] ?? -1)
            .Any(id => id >= 0 && id < materials.Count && materials[id]["TextureFlipbook"] is JArray { Count: >= 5 });
    }
}
