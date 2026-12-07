using System.Buffers.Binary;
using BCnEncoder.Encoder;
using BCnEncoder.Shared;
using SixLabors.ImageSharp;
using SixLabors.ImageSharp.Processing;
using Snowknife.Formats;
using Snowknife.Services;
using SSX_Library;

namespace Snowknife.Repack;

internal static class CourseVenueArt
{
    private const string MenuArchive = @"DATA\MODELS\SSXFE.BIG";
    private const string MenuTexture = "data/models/ssxfe.ssh";
    private const string PreviewPath = @"DATA\VIDEO\GARI.SSS";
    private const int PreviewEdge = 128;
    private const int TextureOffset = 24;
    private const int TextureSize = PreviewEdge * PreviewEdge / 2;
    private const int FrameSize = TextureOffset + TextureSize + 32;

    public static void Prepare(IsoService iso, BigArchiveService big, RefpackService refpack, SshTextureService ssh,
                               string source, string slot, SlopesmithExport? map, string temp, bool singleCourse,
                               ModManagerPackage? package, IDictionary<string, string> files)
    {
        if (slot != "GARI" || map == null || (map.Screenshots.FirstOrDefault() ?? map.TitleImage) is not string artwork)
            return;
        using (var input = File.OpenRead(source))
        {
            string? boot = iso.ReadBootExecutableName(input);
            if (boot is null || !TrickyDiscTargets.Languages.ContainsKey(boot)) return;
        }

        // The venue wall stretches both square textures to the same wide surface. Pack the image with
        // that aspect ratio first so the still and the preview line up without distorting the screenshot.
        using var image = map.LoadMediaImage(artwork);
        image.Mutate(context => context.BackgroundColor(Color.Black).Resize(new ResizeOptions
        {
            Mode = ResizeMode.Pad, Size = new Size(256, 144), PadColor = Color.Black,
        }));
        string stillPath = Path.Combine(temp, "venue-still.png");
        using (var still = image.Clone(context => context.Resize(256, 256)))
            still.SaveAsPng(stillPath);
        byte[] indexedPage = ssh.EncodeCustomPage(stillPath, type2: true);
        image.Mutate(context => context.Resize(PreviewEdge, PreviewEdge));
        var rgba = new byte[PreviewEdge * PreviewEdge * 4];
        image.CopyPixelDataTo(rgba);
        var encoder = new BcEncoder(CompressionFormat.Bc1);
        encoder.Options.IsParallel = false; // Snowknife also runs in the browser's single-threaded worker.
        encoder.OutputOptions.GenerateMipMaps = false;
        byte[] previewPixels = encoder.EncodeToRawBytes(rgba, PreviewEdge, PreviewEdge, PixelFormat.Rgba32)[0];

        string menuSource = Path.Combine(temp, "source-venue.big");
        iso.ExtractFile(source, MenuArchive, menuSource);
        string member = BIG.GetMembersInfo(menuSource).Single(entry =>
            entry.Path.Replace('\\', '/').Equals(MenuTexture, StringComparison.OrdinalIgnoreCase)).Path.Replace('\\', '/');
        string decoded = Path.Combine(temp, "venue-dec");
        BIG.Extract(menuSource, decoded);
        var bank = SshBank.Load(Path.Combine(decoded, member));
        bank.ReplaceIndexed256Pixels("0009", indexedPage);
        bank.ReplaceIndexed256Pixels("0010", indexedPage);

        string previewSource = Path.Combine(temp, "source-venue.sss");
        iso.ExtractFile(source, PreviewPath, previewSource);
        string previewOutput = Path.Combine(temp, "venue.sss");
        File.WriteAllBytes(previewOutput, ReplacePreview(File.ReadAllBytes(previewSource), previewPixels, singleCourse));

        if (package != null)
        {
            package.AddArchiveMembers(MenuArchive, new Dictionary<string, byte[]> { [member] = bank.Bytes });
            package.AddFile(PreviewPath, previewOutput);
        }
        else
        {
            string raw = Path.Combine(temp, "venue-raw");
            big.RawExtractC0fb(menuSource, raw);
            File.WriteAllBytes(Path.Combine(raw, member), refpack.Compress(bank.Bytes));
            string menuOutput = Path.Combine(temp, "venue.big");
            BigArchiveService.CreateArchive(BigType.C0FB, raw, menuOutput, useCompression: false);
            files.Add(MenuArchive, menuOutput);
            files.Add(PreviewPath, previewOutput);
        }
        RepackConsole.Detail($"Packing Garibaldi's Select Venue still and preview from {artwork}");
    }

    internal static byte[] ReplacePreview(byte[] source, ReadOnlySpan<byte> pixels, bool singleCourse)
    {
        if (pixels.Length != TextureSize || source.Length == 0 || source.Length % FrameSize != 0)
            throw new InvalidDataException("Unrecognized Garibaldi venue preview dimensions.");

        // One frame holds the still on a compact disc. Full ISOs and manager packs keep the stock
        // frame count and timing, with the same screenshot in every frame.
        byte[] output = singleCourse ? source[..FrameSize] : source;
        for (int offset = 0; offset < output.Length; offset += FrameSize)
        {
            var frame = output.AsSpan(offset, FrameSize);
            if (!frame[..4].SequenceEqual("SSSF"u8) || BinaryPrimitives.ReadInt32LittleEndian(frame[4..]) != FrameSize ||
                BinaryPrimitives.ReadUInt16LittleEndian(frame[12..]) != PreviewEdge ||
                BinaryPrimitives.ReadUInt16LittleEndian(frame[14..]) != PreviewEdge ||
                !frame.Slice(FrameSize - 12, 4).SequenceEqual("dxss"u8))
                throw new InvalidDataException($"Unrecognized Garibaldi venue preview frame at {offset}.");
            pixels.CopyTo(frame.Slice(TextureOffset, TextureSize));
        }
        return output;
    }
}
