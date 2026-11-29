using System.Buffers.Binary;
using System.Text;
using Snowknife.Repack;

namespace Snowknife.Tests.Repack;

public class CourseMenuTextTests
{
    [Fact]
    public void TwoCourseReplacementsPreserveSharedStringsAndEarlierCredits()
    {
        const int header = 20, table = 36, count = 3774;
        byte[] old = Encoding.Unicode.GetBytes("Retail\0\0");
        byte[] source = new byte[table + count * 4 + old.Length];
        "LOCH"u8.CopyTo(source);
        "LOCL"u8.CopyTo(source.AsSpan(header));
        BinaryPrimitives.WriteInt32LittleEndian(source.AsSpan(16), header);
        BinaryPrimitives.WriteInt32LittleEndian(source.AsSpan(header + 4), source.Length - header);
        BinaryPrimitives.WriteInt32LittleEndian(source.AsSpan(header + 12), count);
        for (int i = 0; i < count; i++)
            BinaryPrimitives.WriteInt32LittleEndian(source.AsSpan(table + i * 4), table + count * 4 - header);
        old.CopyTo(source.AsSpan(table + count * 4));

        byte[] first = CourseMenuText.Replace(source, 3277, "Glacier Ridge by Ada", 3613, "Glacier Ridge");
        byte[] second = CourseMenuText.Replace(first, 3280, "New venue", 3646, "");
        Assert.Equal("Glacier Ridge by Ada", Read(3277));
        Assert.Equal("Glacier Ridge", Read(3613));
        Assert.Equal("New venue", Read(3280));
        Assert.Equal("Retail", Read(3646));
        Assert.Equal("Retail", Read(0));
        Assert.Equal(second.Length - header, BinaryPrimitives.ReadInt32LittleEndian(second.AsSpan(header + 4)));
        Assert.Throws<InvalidDataException>(() => CourseMenuText.Replace(source[..table], 3277, "Venue", 3613, ""));
        string Read(int id)
        {
            int index = BinaryPrimitives.ReadInt32LittleEndian(second.AsSpan(table + id * 4));
            return Encoding.Unicode.GetString(second, header + index, second.Length - header - index).Split('\0')[0];
        }
    }
}
