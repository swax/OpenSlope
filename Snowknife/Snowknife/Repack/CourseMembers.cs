using Snowknife.Services;
using SSX_Library;

namespace Snowknife.Repack;

/// <summary>
/// Stage edits in decoded form. A mod ships this tree directly. Only a disc needs a new C0FB archive,
/// so only that path pays for compression and is constrained by 24-bit stored lengths and offsets.
/// </summary>
internal sealed class CourseMembers
{
    private readonly string _source;
    private readonly string _scratch;
    private readonly string _models;
    private readonly HashSet<string> _changed = new(StringComparer.Ordinal);

    public CourseMembers(string source, string scratch, ModManagerPackage? package)
    {
        _source = source;
        _scratch = scratch;
        string decoded = package?.AddCourse(source) ?? Path.Combine(scratch, "dec");
        if (package == null) BigArchiveService.Extract(source, decoded);
        _models = Path.Combine(decoded, "data", "models");
    }

    public string ModelPath(string name) => Path.Combine(_models, name);
    public string? LightmapName => Path.GetFileName(Directory.GetFiles(_models, "*_L.ssh").FirstOrDefault());

    public void Write(string name, byte[] bytes)
    {
        File.WriteAllBytes(ModelPath(name), bytes);
        _changed.Add(name);
    }

    public void WriteArchive(BigArchiveService big, RefpackService refpack, string output)
    {
        // Unedited members keep their exact original compressed bytes.
        string raw = Path.Combine(_scratch, "raw");
        big.RawExtractC0fb(_source, raw);
        foreach (string name in _changed)
        {
            byte[] source = File.ReadAllBytes(ModelPath(name));
            byte[] packed = refpack.Compress(source);
            if (source.Length > 0xFFFFFF)
                Log.Info($"  {name}: {source.Length:n0} bytes -> {packed.Length:n0} bytes (RefPack)");
            File.WriteAllBytes(Path.Combine(raw, "data", "models", name), packed);
        }
        BigArchiveService.CreateArchive(BigType.C0FB, raw, output, useCompression: false);
    }
}
