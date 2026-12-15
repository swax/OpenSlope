using System.Buffers.Binary;
using Snowknife.Services;
using SSX_Library;

namespace Snowknife.Tests.Services;

public class BigArchiveServiceTests
{
    [Fact]
    public void CompactIndexEndsImmediatelyAfterLastName()
    {
        using var temp = new TempDir();
        temp.Write("members/data/map.pbd", new byte[] { 1, 2, 3 });
        temp.Write("members/data/map.ssh", new byte[] { 4, 5 });
        string output = temp.File("course.big");
        BigArchiveService.CreateArchive(BigType.C0FB, temp.File("members"), output, useCompression: false);
        byte[] bytes = File.ReadAllBytes(output);
        Assert.Equal(2, BinaryPrimitives.ReadUInt16BigEndian(bytes.AsSpan(4)));
        int end = 6;
        for (int i = 0; i < 2; i++)
            end = Array.IndexOf(bytes, (byte)0, end + 6) + 1;
        Assert.Equal(end, 4 + BinaryPrimitives.ReadUInt16BigEndian(bytes.AsSpan(2)));
    }

    [Theory]
    [InlineData(0xFFFFFF, 0x10)]
    [InlineData(0x1000000, 0x90)]
    [InlineData(0x1010203, 0x90)]
    public void LargeRefpackMembersRoundTripAcrossTheSizeBoundary(int count, byte flag)
    {
        using var temp = new TempDir();
        byte[] source = new byte[count];
        "SHPS"u8.CopyTo(source);
        // Include nonzero data at both ends and past the compressor's sliding history.
        new Random(1234).NextBytes(source.AsSpan(4, 300000));
        source[^1] = 0xA5;
        temp.Write("input/data/course.ssh", source);
        string archive = temp.File("course.big");
        BigArchiveService.CreateArchive(BigType.C0FB, temp.File("input"), archive, useCompression: true);

        new BigArchiveService().RawExtractC0fb(archive, temp.File("raw"));
        byte[] packed = File.ReadAllBytes(temp.File("raw/data/course.ssh"));
        Assert.Equal(flag, packed[0]);
        Assert.Equal(0xFB, packed[1]);
        if (flag == 0x90) Assert.Equal(count, BinaryPrimitives.ReadInt32BigEndian(packed.AsSpan(2)));
        else Assert.True(packed.AsSpan(2, 3).SequenceEqual(new byte[] { 0xFF, 0xFF, 0xFF }));

        BigArchiveService.Extract(archive, temp.File("output"));
        Assert.True(source.AsSpan().SequenceEqual(File.ReadAllBytes(temp.File("output/data/course.ssh"))));
    }

    [Fact]
    public void OnlyThePayloadOrderChangesWhenTheLastOffsetWouldOverflow()
    {
        using var temp = new TempDir();
        byte[] large = new byte[0xFFFFFF];
        large[^1] = 0x6B;
        temp.Write("input/a.ssh", large);
        temp.Write("input/b.ssf", "small");
        string archive = temp.File("course.big");
        BigArchiveService.CreateArchive(BigType.C0FB, temp.File("input"), archive, useCompression: false);
        Assert.True(new FileInfo(archive).Length > 0x1000000);
        Assert.Equal(["a.ssh", "b.ssf"], BIG.GetMembersInfo(archive).Select(m => m.Path));
        BigArchiveService.Extract(archive, temp.File("output"));
        Assert.Equal("small", File.ReadAllText(temp.File("output/b.ssf")));
        Assert.True(large.AsSpan().SequenceEqual(File.ReadAllBytes(temp.File("output/a.ssh"))));
    }

    [Theory]
    [InlineData(0x1000000, 1, "size")]
    [InlineData(0xFFFFFF, 0xFFFFFF, "offset")]
    public void UnrepresentableC0fbLayoutsLeaveExistingOutputAlone(int first, int second, string reason)
    {
        using var temp = new TempDir();
        using (var file = File.Create(temp.File("input/a.ssh"))) file.SetLength(first);
        using (var file = File.Create(temp.File("input/b.pbd"))) file.SetLength(second);
        string output = temp.Write("course.big", "original");
        var error = Assert.Throws<InvalidDataException>(() =>
            BigArchiveService.CreateArchive(BigType.C0FB, temp.File("input"), output, useCompression: false));
        Assert.Contains(reason, error.Message);
        Assert.Equal("original", File.ReadAllText(output));
    }

    [Fact]
    public void InvalidRefpackLengthsAndMatchesAreRejected()
    {
        Assert.Throws<InvalidDataException>(() => RefpackService.Decompress([0x90, 0xFB, 1, 0, 0]));
        Assert.Throws<InvalidDataException>(() => RefpackService.Decompress([0x90, 0xFB, 0xFF, 0, 0, 0, 0xFC]));
        Assert.Throws<InvalidDataException>(() => RefpackService.Decompress([0x10, 0xFB, 0, 0, 3, 0, 0, 0xFC]));
        Assert.Throws<InvalidDataException>(() => RefpackService.Decompress([0x10, 0xFB, 0, 0, 3, 0xFC]));
        Assert.Throws<InvalidDataException>(() => RefpackService.Decompress([0x10, 0xFB, 0, 0, 1, 0xFD]));
        Assert.Throws<InvalidDataException>(() => RefpackService.Decompress([0x10, 0xFB, 0, 0, 1, 0xC0]));
    }
}
