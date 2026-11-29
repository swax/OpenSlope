using System.Buffers.Binary;
using Snowknife.Repack;

namespace Snowknife.Tests.Repack;

public class CourseVenueArtTests
{
    private const int FrameSize = 8248, PixelsStart = 24, PixelsSize = 8192;

    [Theory]
    [InlineData(true, 1)]
    [InlineData(false, 2)]
    public void ReplacesOnlyFramePixelsAndKeepsTheExpectedFrameCount(bool compact, int frames)
    {
        byte[] source = [.. Frame(31), .. Frame(72)];
        byte[] original = source.ToArray();
        byte[] pixels = Enumerable.Repeat((byte)0x92, PixelsSize).ToArray();
        byte[] result = CourseVenueArt.ReplacePreview(source, pixels, compact);

        Assert.Equal(frames * FrameSize, result.Length);
        for (int offset = 0; offset < result.Length; offset += FrameSize)
        {
            Assert.Equal(original[offset..(offset + PixelsStart)], result[offset..(offset + PixelsStart)]);
            Assert.Equal(pixels, result[(offset + PixelsStart)..(offset + PixelsStart + PixelsSize)]);
            Assert.Equal(original[(offset + PixelsStart + PixelsSize)..(offset + FrameSize)],
                result[(offset + PixelsStart + PixelsSize)..(offset + FrameSize)]);
        }
    }

    [Fact]
    public void RejectsAnUnrecognizedFrame()
    {
        byte[] source = Frame(31);
        source[12] = 64;
        Assert.Throws<InvalidDataException>(() => CourseVenueArt.ReplacePreview(source, new byte[PixelsSize], false));
        Assert.Throws<InvalidDataException>(() => CourseVenueArt.ReplacePreview(source[..^1], new byte[PixelsSize], true));
    }

    private static byte[] Frame(byte marker)
    {
        var bytes = new byte[FrameSize];
        "SSSF"u8.CopyTo(bytes);
        BinaryPrimitives.WriteInt32LittleEndian(bytes.AsSpan(4), FrameSize);
        BinaryPrimitives.WriteUInt16LittleEndian(bytes.AsSpan(12), 128);
        BinaryPrimitives.WriteUInt16LittleEndian(bytes.AsSpan(14), 128);
        bytes[PixelsStart] = marker;
        bytes[^17] = marker;
        "dxss"u8.CopyTo(bytes.AsSpan(FrameSize - 12));
        return bytes;
    }
}
