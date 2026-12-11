using System.Buffers.Binary;
using System.Text;
using DiscUtils;
using DiscUtils.Iso9660;
using Snowknife.Export;
using Snowknife.Formats;
using Snowknife.Services;

namespace Snowknife.Repack;

/// <summary>Build a fresh ISO9660 filesystem. The small scratch disc holds only files that the existing
/// executable and audio installers may edit. All donor lookups still see the complete source disc.</summary>
internal sealed class SingleCourseDisc(IsoService iso, string source, string level, string temp)
{
    private const string Audio = @"DATA\AUDIO\AUDIO.BIG";
    private const string Music = @"DATA\AUDIO\MUSIC.BIG";
    private const string MusicInf = @"DATA\CONFIG\MUSIC.INF";
    private const string Playlist = @"DATA\CONFIG\MUSICMAP.INF";
    private const string Banks = @"DATA\CONFIG\BANKS.INF";
    private const string Speech = @"DATA\AUDIO\SPEECH.BIG";

    public string Scratch => Path.Combine(temp, "mutable.iso");

    private DiscFileInfo Required(CDReader cd, string path) =>
        iso.FindIsoFile(cd, path) ?? throw new InvalidDataException($"Single-course export needs {path} on the source disc.");

    private string ReadText(CDReader cd, string path)
    {
        using var stream = Required(cd, path).OpenRead();
        using var reader = new StreamReader(stream, Encoding.ASCII);
        return reader.ReadToEnd();
    }

    private string Select(CDReader cd, string path, Func<string, bool> keep)
    {
        using var input = new BufferedStream(Required(cd, path).OpenRead());
        string file = Path.Combine(temp, "selected-" + BigfPaths.FileName(path));
        BigfRebuilder.SelectMembers(input, file, keep);
        return file;
    }

    public void Prepare(bool authoredMusic)
    {
        using var src = File.OpenRead(source);
        string? boot = iso.ReadBootExecutableName(src);
        if (boot is null || !TrickyDiscTargets.Languages.ContainsKey(boot))
            throw new InvalidDataException("Single-course export needs a US or European SSX Tricky PS2 disc.");
        using var cd = iso.OpenIso(src);
        using var image = new Image();
        foreach (string path in new[] { "SYSTEM.CNF", boot, Banks, Audio })
            image.Add(path, Required(cd, path));
        if (authoredMusic)
        {
            string map = ReadText(cd, Playlist), inf = ReadText(cd, MusicInf);
            var entries = CustomMusicInject.LeadSong(level, map, inf).Entries.AsEnumerable();
            // TRICK is a shared special song, even on discs with only one playable course.
            if (MusicExporter.ParseInf(map).ContainsKey("TRICK"))
                entries = entries.Concat(CustomMusicInject.LeadSong("TRICK", map, inf).Entries);
            var members = entries.Where(e => e.Key is "PATHDATA" or "MUSDATA" or "LOOPDATA")
                .Select(e => BigfPaths.FileName(e.Value)).ToHashSet(StringComparer.OrdinalIgnoreCase);
            image.Builder.AddFile(Music + ";1", Select(cd, Music, members.Contains));
            image.Add(Playlist, Required(cd, Playlist));
            image.Add(MusicInf, Required(cd, MusicInf));
        }
        image.Builder.Build(Scratch);
    }

    public void Write(string output, string courseArchive, IReadOnlyDictionary<string, string>? menuFiles = null)
    {
        using var src = File.OpenRead(source);
        using var cd = iso.OpenIso(src);
        using var scratchStream = File.OpenRead(Scratch);
        using var scratch = iso.OpenIso(scratchStream);
        var replacements = Files(scratch.Root).ToDictionary(f => iso.CleanName(f.FullName).TrimStart('\\'),
            f => (Func<Stream>)(() => f.OpenRead()), StringComparer.OrdinalIgnoreCase);
        var banks = SoundIndexService.ParseBanksInf(ReadText(cd, Banks), level);
        var unusedBanks = banks.CourseBanks.Except(banks.LevelBanks.Values, StringComparer.OrdinalIgnoreCase)
            .Select(name => name + ".bnk").ToHashSet(StringComparer.OrdinalIgnoreCase);
        string audio = Select(scratch, Audio, name => !unusedBanks.Contains(name));
        string speech = Select(cd, Speech, name => name.EndsWith(".bnk", StringComparison.OrdinalIgnoreCase));
        replacements[Audio] = () => File.OpenRead(audio);
        replacements[Speech] = () => File.OpenRead(speech);
        // A registered speech event waits for its streamed dialogue. Suppress registration through
        // the retail configuration while retaining the character-select banks loaded independently.
        replacements[@"DATA\CONFIG\SPEECH.INF"] = () => new MemoryStream("# No commentary streams on this disc.\r\n"u8.ToArray());
        replacements[@"DATA\CONFIG\INTROMUS.INF"] = () => new MemoryStream("# No stock race intro.\r\n"u8.ToArray());
        replacements[$@"DATA\MODELS\{level}.BIG"] = () => File.OpenRead(courseArchive);
        if (menuFiles != null)
            foreach (var (path, file) in menuFiles) replacements[path] = () => File.OpenRead(file);
        // The retail selector opens each highlighted venue's preview while navigating to the target.
        // Its SSSF frames are independently decodable, so one frame per venue is sufficient.
        foreach (var video in cd.GetDirectoryInfo(@"DATA\VIDEO").GetFiles())
        {
            string name = iso.CleanName(video.Name);
            if (name.StartsWith('J') || !name.EndsWith(".SSS", StringComparison.OrdinalIgnoreCase)) continue;
            replacements.TryAdd(@"DATA\VIDEO\" + name, () => VenuePreview(video));
        }

        string building = Path.GetFullPath(output) + ".building-" + Guid.NewGuid().ToString("N");
        try
        {
            TrickyDvd.Write(src, building, path => Keep(path, level), replacements);
            File.Move(building, output, overwrite: true);
        }
        finally { File.Delete(building); }
        RepackConsole.Detail($"Single-course ISO: {new FileInfo(output).Length:N0} bytes (source {src.Length:N0}). Select {level} in the retail menu.");
    }

    private static IEnumerable<DiscFileInfo> Files(DiscDirectoryInfo directory) =>
        directory.GetFiles().Concat(directory.GetDirectories().SelectMany(Files));

    private static Stream VenuePreview(DiscFileInfo video)
    {
        using var input = video.OpenRead();
        Span<byte> header = stackalloc byte[8];
        if (input.Length < header.Length) return video.OpenRead();
        input.ReadExactly(header);
        int size = BinaryPrimitives.ReadInt32LittleEndian(header[4..]);
        if (!header[..4].SequenceEqual("SSSF"u8) || size < header.Length || size > input.Length || size > 1024 * 1024)
            return video.OpenRead();
        var frame = new byte[size];
        header.CopyTo(frame);
        input.ReadExactly(frame.AsSpan(header.Length));
        return new MemoryStream(frame);
    }

    private static bool Keep(string path, string slot)
    {
        // Prepare supplies these files together with MUSIC.BIG when the course has a soundtrack.
        // A compact disc without that archive must not advertise the donor's playlists.
        if (path == MusicInf || path == Playlist) return false;
        string name = BigfPaths.FileName(path);
        string courseCamera = slot switch
        {
            "GARI" => "GARIBALD", "MEGAPLE" => "TOKYO", "MERQUER" => "MERQURY", "MESA" => "MESABLAN",
            "PIPE" => "PIPEDREA", "SNOW" => "SNOWDREA", "UNTRACK" => "UNTRACKE", _ => slot,
        };
        return path[..(path.Length - name.Length)] switch
        {
            @"DATA\AUDIO\" => false,
            @"DATA\MODELS\" => name == "SSXFE.BIG",
            @"DATA\CAMERA\" => name is "COMMONOB.CML" or "SCRIPTS.CML" or "MODELIST.TUL" || name == courseCamera + ".CML",
            @"DATA\VIDEO\" => name == "EABIG.MPC" || name == "J" + slot + ".SSS",
            @"DATA\TUTORIAL\" => slot == "TRICK" || name == "TRICKDEF.DAT",
            @"DATA\TEXTURES\" => !name.StartsWith("TB", StringComparison.Ordinal) && !name.StartsWith("DVD_", StringComparison.Ordinal),
            @"DATA\VIDEO\TB\" => false,
            _ => true,
        };
    }

    // DiscUtils reads these streams lazily while laying out the completed volume.
    private sealed class Image : IDisposable
    {
        public CDBuilder Builder { get; } = new() { UseJoliet = false };
        private readonly List<Stream> _streams = [];

        public void Add(string path, DiscFileInfo file)
        {
            var stream = file.OpenRead();
            _streams.Add(stream);
            Builder.AddFile(path + ";1", stream);
        }

        public void Dispose()
        {
            foreach (var stream in _streams) stream.Dispose();
        }
    }
}
