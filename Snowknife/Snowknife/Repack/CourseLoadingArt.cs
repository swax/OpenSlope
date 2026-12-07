using SixLabors.Fonts;
using SixLabors.ImageSharp;
using SixLabors.ImageSharp.Drawing.Processing;
using SixLabors.ImageSharp.PixelFormats;
using SixLabors.ImageSharp.Processing;
using Snowknife.Formats;
using Snowknife.Services;
using SSX_Library;
using SSX_Library.EATextureLibrary;

namespace Snowknife.Repack;

internal static class CourseLoadingArt
{
    internal const string Archive = @"DATA\TEXTURES\PS2LOAD.BIG";
    private const string Member = "ldtrackgari.ssh";
    private const int Edge = 256;
    private const int CardWidth = 640;
    private const int CardHeight = 200;
    private const int CaptionHeight = 38;
    private static readonly Lazy<Font> CaptionFont = new(() =>
    {
        using var font = typeof(CourseLoadingArt).Assembly.GetManifestResourceStream(
            "Snowknife.Repack.Fonts.BarlowCondensed-SemiBold.ttf")
            ?? throw new InvalidOperationException("Missing the Garibaldi loading caption font.");
        return new FontCollection().Add(font).CreateFont(30);
    });

    public static string? Build(IsoService iso, BigArchiveService big, RefpackService refpack, SshTextureService ssh,
                                string source, string slot, SlopesmithExport? map, string temp, ModManagerPackage? package)
    {
        if (slot != "GARI" || map == null) return null;
        string? titleImage = map.TitleImage;
        string release = CourseMenuText.ReleaseLine(package?.Release.Version ?? map.Version, package?.ExportDate ?? map.ExportDate);
        if (titleImage == null && release.Length == 0) return null;
        using (var input = File.OpenRead(source))
        {
            string? boot = iso.ReadBootExecutableName(input);
            if (boot is null || !TrickyDiscTargets.Languages.ContainsKey(boot)) return null;
        }

        string previous = Path.Combine(temp, "source-load.big");
        iso.ExtractFile(source, Archive, previous);
        string extracted = Path.Combine(temp, "load-dec");
        BIG.Extract(previous, extracted);
        string bankPath = Path.Combine(extracted, Member);
        byte[] bank = File.ReadAllBytes(bankPath);
        using var image = titleImage == null ? ReadRetailArt(bankPath) : map.LoadMediaImage(titleImage);
        using var card = RenderCard(image, release);
        string resized = Path.Combine(temp, "loading-title.png");
        card.SaveAsPng(resized);
        byte[] encoded = ssh.EncodeCustomPage(resized, type2: true, halfBright: false);
        ReplacePixels(bank, encoded);
        RepackConsole.Detail("Packing Garibaldi's loading card in PS2LOAD.BIG");

        if (package != null)
        {
            package.AddArchiveMembers(Archive, new Dictionary<string, byte[]> { [Member] = bank });
            return null;
        }
        string raw = Path.Combine(temp, "load-raw");
        big.RawExtractC0fb(previous, raw);
        File.WriteAllBytes(Path.Combine(raw, Member), refpack.Compress(bank));
        string output = Path.Combine(temp, "ps2load.big");
        BigArchiveService.CreateArchive(BigType.C0FB, raw, output, useCompression: false);
        return output;
    }

    private static Image<Rgba32> ReadRetailArt(string bankPath)
    {
        var shape = new OldShapeHandler();
        shape.LoadShape(bankPath);
        var image = shape.ShapeImages.Single().Image;
        image.Mutate(context => context.Resize(CardWidth, CardHeight));
        return image;
    }

    internal static Image<Rgba32> RenderCard(Image<Rgba32> image, string release)
    {
        // Tricky stretches the square texture into a 3.2:1 card. Compose artwork and text at the display
        // aspect ratio first, then encode the whole card into the square texture.
        int artHeight = release.Length > 0 ? CardHeight - CaptionHeight : CardHeight;
        var card = new Image<Rgba32>(CardWidth, CardHeight, Color.Black.ToPixel<Rgba32>());
        using var art = image.Clone(context => context.Resize(new ResizeOptions
        {
            Mode = ResizeMode.Pad,
            Size = new Size(CardWidth, artHeight),
            PadColor = Color.Black,
        }));
        card.Mutate(context =>
        {
            context.DrawImage(art, new Point(0, 0), 1);
            if (release.Length > 0)
                context.Paint(canvas => canvas.DrawText(new RichTextOptions(CaptionFont.Value)
                {
                    Origin = new PointF(CardWidth / 2f, artHeight + CaptionHeight / 2f),
                    HorizontalAlignment = HorizontalAlignment.Center,
                    VerticalAlignment = VerticalAlignment.Center,
                }, release, Brushes.Solid(Color.White), null));
            context.Resize(Edge, Edge);
        });
        return card;
    }

    internal static void ReplacePixels(byte[] bank, byte[] encodedPage)
    {
        var ssh = SshBank.Load(bank);
        if (ssh.Count != 1 || ssh.Dir[0].Name != "vnga")
            throw new InvalidDataException("Unrecognized Garibaldi loading texture bank.");
        ssh.ReplaceIndexed256Pixels("vnga", encodedPage);
    }
}
