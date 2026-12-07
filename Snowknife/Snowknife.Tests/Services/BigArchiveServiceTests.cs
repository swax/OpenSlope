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
}
