using System.Buffers.Binary;
using System.Globalization;
using System.Text;
using System.Text.RegularExpressions;
using Snowknife.Services;

namespace Snowknife.Repack;

internal static class CourseMenuText
{
    // kFEHelp_<venue> in Select Venue, k<venue>_namenocaps and k<venue>_description for loading.
    // The US CONSTANT.LOC names these IDs. The three European languages use the same table.
    private static readonly Dictionary<string, (int Help, int Name, int Description)> Venues = new()
    {
        ["GARI"] = (3277, 3613, 238), ["SNOW"] = (3278, 3688, 523), ["ELYSIUM"] = (3279, 3576, 42),
        ["MESA"] = (3280, 3646, 320), ["MERQUER"] = (3281, 3645, 314), ["ALOHA"] = (3282, 3573, 12),
        ["PIPE"] = (3283, 3685, 496), ["MEGAPLE"] = (3284, 3689, 547), ["ALASKA"] = (3285, 3693, 3221),
        ["UNTRACK"] = (3286, 3692, 576),
    };

    public static Dictionary<string, string> Build(IsoService iso, string image, string level, SlopesmithExport? map,
                                                    string temp, ModManagerPackage? package = null)
    {
        var files = new Dictionary<string, string>();
        if (map == null || !Venues.TryGetValue(level, out var venue)) return files;
        string title = MenuText(package?.Release.Name ?? map.Title, 32);
        string author = MenuText(package?.Release.Author ?? map.Author, 32);
        string description = MenuText(map.Description, 120);
        string release = ReleaseLine(package?.Release.Version ?? map.Version, package?.ExportDate ?? map.ExportDate);
        if (title.Length == 0 && author.Length == 0 && description.Length == 0 && release.Length == 0) return files;
        string loadingDescription = AppendRelease(description, release, 120);
        using var stream = File.OpenRead(image);
        string? boot = iso.ReadBootExecutableName(stream);
        if (boot is null || !TrickyDiscTargets.Languages.TryGetValue(boot, out var languages)) return files;
        using var cd = iso.OpenIso(stream);
        foreach (string language in languages)
        {
            string by = language switch { "FRENCH" => "par", "GERMAN" => "von", _ => "by" };
            string credit = author.Length == 0 ? title : (title + " " + by + " " + author).TrimStart();
            string help = credit.Length == 0 || description.Length == 0 ? credit + description : credit + ". " + description;
            var entries = new Dictionary<int, string>
            {
                [venue.Help] = AppendRelease(help, release, 120),
                [venue.Name] = title,
                [venue.Description] = loadingDescription,
            };
            string path = $@"DATA\LANG\{language}.LOC";
            if (package != null)
            {
                package.AddLocale(path, entries);
                continue;
            }
            var file = iso.FindIsoFile(cd, path) ?? throw new InvalidDataException($"Course menu needs {path}.");
            using var input = file.OpenRead();
            var data = new byte[input.Length];
            input.ReadExactly(data);
            string output = Path.Combine(temp, language + ".loc");
            File.WriteAllBytes(output, Replace(data, entries));
            files.Add(path, output);
        }
        return files;
    }

    internal static string ReleaseLine(string? version, string? exportDate)
    {
        version = MenuText(version, 24);
        string date = DateTimeOffset.TryParse(exportDate, CultureInfo.InvariantCulture, DateTimeStyles.AssumeUniversal, out var dateTime)
            ? dateTime.UtcDateTime.ToString("yyyy-MM-dd", CultureInfo.InvariantCulture) : "";
        if (version.Length == 0) return date;
        string label = version.StartsWith('v') && version.Length > 1 && char.IsDigit(version[1]) ? version : "v" + version;
        return date.Length == 0 ? label : label + " - " + date;
    }

    internal static string AppendRelease(string text, string release, int limit)
    {
        if (release.Length == 0) return MenuText(text, limit);
        if (text.Length == 0) return release;
        return MenuText(text, limit - release.Length - 3) + " (" + release + ")";
    }

    private static string MenuText(string? text, int limit)
    {
        // Retail menu strings have formatting/control tokens and a limited font and layout.
        string clean = Regex.Replace((text ?? "").Replace("%", " percent "), @"[~\p{C}\s]+", " ").Trim();
        return clean.Length <= limit ? clean : clean[..(limit - 3)].TrimEnd() + "...";
    }

    internal static byte[] Replace(byte[] source, IReadOnlyDictionary<int, string> entries)
    {
        // Retail LOCH + LOCL. Append strings and redirect just their offsets: other IDs can
        // share a string, and repack-many may already have edited another course in this file.
        const int locl = 20, table = locl + 16;
        if (source.Length < table || !source.AsSpan(0, 4).SequenceEqual("LOCH"u8) ||
            BinaryPrimitives.ReadInt32LittleEndian(source.AsSpan(16)) != locl ||
            !source.AsSpan(locl, 4).SequenceEqual("LOCL"u8) ||
            BinaryPrimitives.ReadInt32LittleEndian(source.AsSpan(locl + 4)) != source.Length - locl ||
            BinaryPrimitives.ReadInt32LittleEndian(source.AsSpan(locl + 12)) != 3774 || source.Length < table + 3774 * 4)
            throw new InvalidDataException("Unrecognized Tricky course menu language table.");
        using var output = new MemoryStream();
        output.Write(source);
        Span<byte> word = stackalloc byte[4];
        foreach (var (id, value) in entries)
        {
            if (value.Length == 0) continue;
            int offset = checked((int)output.Length - locl);
            output.Position = table + id * 4;
            BinaryPrimitives.WriteInt32LittleEndian(word, offset);
            output.Write(word);
            output.Position = output.Length;
            output.Write(Encoding.Unicode.GetBytes(value + "\0\0"));
        }
        var result = output.ToArray();
        BinaryPrimitives.WriteInt32LittleEndian(result.AsSpan(locl + 4), result.Length - locl);
        return result;
    }
}
