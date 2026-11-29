using System.Buffers.Binary;
using System.Text;
using System.Text.RegularExpressions;
using Snowknife.Services;

namespace Snowknife.Repack;

internal static class CourseMenuText
{
    // kFEHelp_<venue> in Select Venue, k<venue>_namenocaps on the loading screen.
    // The US CONSTANT.LOC names these IDs. The three European languages use the same table.
    private static readonly Dictionary<string, (int Help, int Name)> Venues = new()
    {
        ["GARI"] = (3277, 3613), ["SNOW"] = (3278, 3688), ["ELYSIUM"] = (3279, 3576),
        ["MESA"] = (3280, 3646), ["MERQUER"] = (3281, 3645), ["ALOHA"] = (3282, 3573),
        ["PIPE"] = (3283, 3685), ["MEGAPLE"] = (3284, 3689), ["ALASKA"] = (3285, 3693),
        ["UNTRACK"] = (3286, 3692),
    };

    public static Dictionary<string, string> Build(IsoService iso, string image, string level, SlopesmithExport? map, string temp)
    {
        var files = new Dictionary<string, string>();
        if (map == null || !Venues.TryGetValue(level, out var venue)) return files;
        string title = MenuText(map.Title, 32), author = MenuText(map.Author, 32);
        string description = MenuText(map.Description, 120);
        if (title.Length == 0 && author.Length == 0 && description.Length == 0) return files;
        using var stream = File.OpenRead(image);
        string? boot = iso.ReadBootExecutableName(stream);
        if (boot is null || !TrickyDiscTargets.Languages.TryGetValue(boot, out var languages)) return files;
        using var cd = iso.OpenIso(stream);
        foreach (string language in languages)
        {
            string by = language switch { "FRENCH" => "par", "GERMAN" => "von", _ => "by" };
            string credit = author.Length == 0 ? title : (title + " " + by + " " + author).TrimStart();
            string help = credit.Length == 0 || description.Length == 0 ? credit + description : credit + ". " + description;
            string path = $@"DATA\LANG\{language}.LOC";
            var file = iso.FindIsoFile(cd, path) ?? throw new InvalidDataException($"Course menu needs {path}.");
            using var input = file.OpenRead();
            var data = new byte[input.Length];
            input.ReadExactly(data);
            string output = Path.Combine(temp, language + ".loc");
            File.WriteAllBytes(output, Replace(data, venue.Help, MenuText(help, 120), venue.Name, title));
            files.Add(path, output);
        }
        return files;
    }

    private static string MenuText(string? text, int limit)
    {
        // Retail menu strings have formatting/control tokens and a limited font and layout.
        string clean = Regex.Replace((text ?? "").Replace("%", " percent "), @"[~\p{C}\s]+", " ").Trim();
        return clean.Length <= limit ? clean : clean[..(limit - 3)].TrimEnd() + "...";
    }

    internal static byte[] Replace(byte[] source, int helpId, string help, int titleId, string title)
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
        void Set(int id, string value)
        {
            if (value.Length == 0) return;
            int offset = checked((int)output.Length - locl);
            output.Position = table + id * 4;
            Span<byte> word = stackalloc byte[4];
            BinaryPrimitives.WriteInt32LittleEndian(word, offset);
            output.Write(word);
            output.Position = output.Length;
            output.Write(Encoding.Unicode.GetBytes(value + "\0\0"));
        }
        Set(helpId, help);
        Set(titleId, title);
        var result = output.ToArray();
        BinaryPrimitives.WriteInt32LittleEndian(result.AsSpan(locl + 4), result.Length - locl);
        return result;
    }
}
