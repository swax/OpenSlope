using System.Buffers.Binary;
using System.Text;
using DiscUtils.Iso9660;
using Snowknife.Formats;
using Snowknife.Repack;
using Snowknife.Services;

namespace Snowknife.Tests.Repack;

public class SingleCourseDiscTests
{
    [Theory]
    [InlineData(false, false)]
    [InlineData(true, false)]
    [InlineData(false, true)]
    public void PacksOnlyTheBuiltCourseAndItsPlaybackDependencies(bool authoredMusic, bool customVenue)
    {
        using var temp = new TempDir();
        const string missing = "unused-retail-media-marker";
        byte[] unwanted = Encoding.ASCII.GetBytes(missing);
        string elf = ModManagerPackage.SupportedExecutable;
        var builder = new CDBuilder { UseJoliet = false };
        void Add(string path, byte[] bytes) => builder.AddFile(path + ";1", bytes);
        Add("SYSTEM.CNF", Encoding.ASCII.GetBytes($"BOOT2 = cdrom0:\\{elf};1\r\n"));
        Add(elf, "retail executable"u8.ToArray());
        Add(@"DATA\CONFIG\BANKS.INF", "[GARI]\r\n BANK = \"gari.bnk\"\r\n[MESA]\r\n BANK = \"mesa.bnk\""u8.ToArray());
        Add(@"DATA\CONFIG\MUSICMAP.INF", "[GARI]\r\n SONG = \"Lead\"\r\n[TRICK]\r\n SONG = \"Special\""u8.ToArray());
        string SongSettings(string title, string file) => $"[{title}]\nPATHDATA = {file}.mpf\nMUSDATA = {file}.mus\n";
        Add(@"DATA\CONFIG\MUSIC.INF", Encoding.ASCII.GetBytes(
            SongSettings("Lead song", "lead") + SongSettings("Special", "trick") + "LOOPDATA = trick.bnk\n"));
        Add(@"DATA\CONFIG\SPEECH.INF", "stock speech"u8.ToArray());
        Add(@"DATA\CONFIG\INTROMUS.INF", "stock intro"u8.ToArray());
        Add(@"DATA\AUDIO\AUDIO.BIG", Bank(("gari.bnk", [1]), ("mesa.bnk", unwanted), ("zboard.bnk", [3])));
        Add(@"DATA\AUDIO\MUSIC.BIG", Bank(("lead.mpf", [1]), ("lead.mus", [2]), ("other.mus", unwanted),
            ("trick.mpf", [3]), ("trick.mus", [4]), ("trick.bnk", [5])));
        Add(@"DATA\AUDIO\SPEECH.BIG", Bank(("feselect0.bnk", [1]), ("lines.dat", unwanted)));
        Add(@"DATA\VIDEO\EABIG.MPC", "boot movie"u8.ToArray());
        Add(@"DATA\VIDEO\SSXINTRO.MPC", unwanted);
        byte[] frame = [.. "SSSF"u8, 12, 0, 0, 0, 1, 2, 3, 4];
        Add(@"DATA\VIDEO\GARI.SSS", [.. frame, .. frame]);
        Add(@"DATA\VIDEO\MESA.SSS", [.. frame, .. frame]);
        Add(@"DATA\VIDEO\JGARI.SSS", "finish board"u8.ToArray());
        Add(@"DATA\VIDEO\JMESA.SSS", unwanted);
        Add(@"DATA\MODELS\GARI.BIG", unwanted);
        Add(@"DATA\MODELS\MESA.BIG", unwanted);
        Add(@"DATA\MODELS\SSXFE.BIG", "menu"u8.ToArray());
        Add(@"DATA\VIDEO\TRACKS.MPC", unwanted);
        string source = temp.File("source.iso");
        builder.Build(source);
        // The retail Tricky primary volume ends at sector 17. Drop the generic builder's supplementary
        // descriptor to give the synthetic fixture the same descriptor sequence as the real discs.
        using (var file = File.Open(source, FileMode.Open, FileAccess.ReadWrite))
        {
            file.Position = 18 * 2048;
            byte[] sector = new byte[2048];
            file.ReadExactly(sector);
            file.Position = 17 * 2048;
            file.Write(sector);
        }
        byte[] before = File.ReadAllBytes(source);
        var iso = new IsoService();
        var compact = new SingleCourseDisc(iso, source, "GARI", temp.Path);
        compact.Prepare(authoredMusic);
        // The normal course-bank injector can grow and relocate the scratch ISO's audio archive.
        byte[] customSound = new byte[8192];
        customSound[0] = 42;
        iso.ReplaceFile(compact.Scratch, @"DATA\AUDIO\AUDIO.BIG", temp.Write("changed.big",
            Bank(("gari.bnk", customSound), ("mesa.bnk", unwanted), ("zboard.bnk", [3]))));
        byte[] course = new byte[5001];
        course[^1] = 123;
        string output = temp.File("compact.iso");
        byte[] newPreview = [.. frame[..^1], 99];
        compact.Write(output, temp.Write("authored.big", course), customVenue ? new Dictionary<string, string>
        {
            [@"DATA\VIDEO\GARI.SSS"] = temp.Write("authored.sss", newPreview),
            [@"DATA\MODELS\SSXFE.BIG"] = temp.Write("authored-menu.big", "new menu"u8.ToArray()),
        } : null);

        using var image = File.OpenRead(output);
        using var cd = iso.OpenIso(image);
        byte[] Read(string path)
        {
            using var member = iso.FindIsoFile(cd, path)!.OpenRead();
            using var bytes = new MemoryStream();
            member.CopyTo(bytes);
            return bytes.ToArray();
        }
        Assert.Equal(elf, iso.ReadBootExecutableName(image));
        Assert.Equal("retail executable"u8.ToArray(), Read(elf));
        Assert.Equal(course, Read(@"DATA\MODELS\GARI.BIG"));
        Assert.Equal((customVenue ? "new menu"u8 : "menu"u8).ToArray(), Read(@"DATA\MODELS\SSXFE.BIG"));
        Assert.Null(iso.FindLevelBig(cd, "MESA"));
        Assert.Null(iso.FindIsoFile(cd, @"DATA\VIDEO\TRACKS.MPC"));
        Assert.Equal(customVenue ? newPreview : frame, Read(@"DATA\VIDEO\GARI.SSS"));
        Assert.Equal(frame, Read(@"DATA\VIDEO\MESA.SSS"));
        Assert.Equal("finish board"u8.ToArray(), Read(@"DATA\VIDEO\JGARI.SSS"));
        Assert.Null(iso.FindIsoFile(cd, @"DATA\VIDEO\SSXINTRO.MPC"));
        Assert.Null(iso.FindIsoFile(cd, @"DATA\VIDEO\JMESA.SSS"));
        var audio = BigfArchive.Load(Read(@"DATA\AUDIO\AUDIO.BIG"));
        Assert.Equal(customSound, audio.Members.Single(m => m.Path.EndsWith("gari.bnk", StringComparison.Ordinal)).Data);
        Assert.Equal(authoredMusic, iso.FindIsoFile(cd, @"DATA\AUDIO\MUSIC.BIG") != null);
        Assert.Equal(authoredMusic, iso.FindIsoFile(cd, @"DATA\CONFIG\MUSICMAP.INF") != null);
        Assert.Equal(authoredMusic, iso.FindIsoFile(cd, @"DATA\CONFIG\MUSIC.INF") != null);
        if (authoredMusic)
        {
            var music = BigfArchive.Load(Read(@"DATA\AUDIO\MUSIC.BIG"));
            Assert.Equal(new[] { "lead.mpf", "lead.mus", "trick.bnk", "trick.mpf", "trick.mus" },
                music.Members.Select(member => BigfPaths.FileName(member.Path)).Order(StringComparer.Ordinal));
        }
        byte[] packed = File.ReadAllBytes(output);
        Assert.Equal(-1, packed.AsSpan().IndexOf(unwanted));
        Assert.Equal((long)packed.Length, 2048L * BinaryPrimitives.ReadUInt32LittleEndian(packed.AsSpan(16 * 2048 + 80)));
        Assert.Equal(before, File.ReadAllBytes(source));
        Assert.Throws<FileNotFoundException>(() => compact.Write(output, temp.File("absent.big")));
        Assert.Equal(packed, File.ReadAllBytes(output));
        Assert.Empty(Directory.GetFiles(temp.Path, "*.building-*"));
    }

    private static byte[] Bank(params (string Name, byte[] Data)[] entries)
    {
        var archive = new BigfArchive();
        foreach (var (name, data) in entries)
            archive.Members.Add(new BigfArchive.Member { Path = @"data\audio\" + name, Data = data });
        return archive.Write();
    }
}
