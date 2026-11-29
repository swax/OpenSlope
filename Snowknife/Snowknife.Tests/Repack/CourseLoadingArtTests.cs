using System.Buffers.Binary;
using SixLabors.ImageSharp;
using SixLabors.ImageSharp.PixelFormats;
using Snowknife.Repack;
using Snowknife.Services;

namespace Snowknife.Tests.Repack;

public class CourseLoadingArtTests
{
    [Fact]
    public void ReleaseCaptionRendersInTheLoadingCardBelowTheArt()
    {
        using var image = new Image<Rgba32>(680, 220, new Rgba32(12, 105, 160, 255));
        using var card = CourseLoadingArt.RenderCard(image, "v2.01-beta - 2026-11-29");
        Assert.Equal((256, 256), (card.Width, card.Height));
        Assert.Equal(new Rgba32(12, 105, 160, 255), card[128, 96]);
        Assert.Contains(Enumerable.Range(207, 40), y =>
            Enumerable.Range(32, 192).Any(x => card[x, y].R > 200 && card[x, y].G > 200));
    }

    [Fact]
    public void TitleArtUsesTheExistingTextureAndKeepsItsSpriteMetadata()
    {
        const int imageOffset = 32;
        const int imageLength = 16 + 256 * 256;
        const int paletteLength = 16 + 256 * 4;
        const int paletteOffset = imageOffset + imageLength;
        int metadataOffset = paletteOffset + paletteLength;
        byte[] bank = new byte[metadataOffset + 16];
        "SHPS"u8.CopyTo(bank);
        BinaryPrimitives.WriteInt32LittleEndian(bank.AsSpan(4), bank.Length);
        BinaryPrimitives.WriteInt32LittleEndian(bank.AsSpan(8), 1);
        "G278vnga"u8.CopyTo(bank.AsSpan(12));
        BinaryPrimitives.WriteInt32LittleEndian(bank.AsSpan(20), imageOffset);
        BinaryPrimitives.WriteInt32LittleEndian(bank.AsSpan(imageOffset), (imageLength << 8) | 2);
        BinaryPrimitives.WriteUInt16LittleEndian(bank.AsSpan(imageOffset + 4), 256);
        BinaryPrimitives.WriteUInt16LittleEndian(bank.AsSpan(imageOffset + 6), 256);
        BinaryPrimitives.WriteInt32LittleEndian(bank.AsSpan(paletteOffset), (paletteLength << 8) | 33);
        "sprite metadata!"u8.CopyTo(bank.AsSpan(metadataOffset));
        var old = bank.ToArray();
        using var temp = new TempDir();
        string title = temp.File("title.png");
        using (var image = new Image<Rgba32>(256, 256, new Rgba32(240, 120, 20, 255)))
            image.SaveAsPng(title);
        byte[] page = new SshTextureService().EncodeCustomPage(title, type2: true, halfBright: false);
        CourseLoadingArt.ReplacePixels(bank, page);

        Assert.Equal(old[..(imageOffset + 16)], bank[..(imageOffset + 16)]);
        Assert.Equal(old[paletteOffset..(paletteOffset + 16)], bank[paletteOffset..(paletteOffset + 16)]);
        Assert.Equal(old[metadataOffset..], bank[metadataOffset..]);
        int firstPixel = paletteOffset + 16 + 4 * bank[imageOffset + 16];
        Assert.Equal(new byte[] { 240, 120, 20, 128 }, bank[firstPixel..(firstPixel + 4)]);
    }
}
