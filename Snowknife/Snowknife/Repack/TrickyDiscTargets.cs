using Newtonsoft.Json.Linq;

namespace Snowknife.Repack;

internal static class TrickyDiscTargets
{
    // SYSTEM.CNF identifies the release. Each release has its own set of active DATA/LANG tables.
    internal static IReadOnlyDictionary<string, string[]> Languages { get; } = Load();

    private static Dictionary<string, string[]> Load()
    {
        using var resource = typeof(TrickyDiscTargets).Assembly.GetManifestResourceStream("Snowknife.Repack.tricky-disc-targets.json")
            ?? throw new InvalidOperationException("Missing Tricky disc target definitions.");
        using var reader = new StreamReader(resource);
        return JArray.Parse(reader.ReadToEnd()).ToDictionary(
            target => (string)target["executable"]!,
            target => target["languages"]!.Select(language => (string)language!).ToArray(),
            StringComparer.OrdinalIgnoreCase);
    }
}
