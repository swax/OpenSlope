using System.Buffers.Binary;
using System.Text;
using Snowknife.Repack;

namespace Snowknife.Tests.Repack;

public class CourseMenuTextTests
{
    [Fact]
    public void ReleaseLineSurvivesLongDescriptionsAndUsesTheUtcExportDate()
    {
        string release = CourseMenuText.ReleaseLine("02-beta", "2026-11-29T22:34:00-05:00");
        Assert.Equal("v02-beta - 2026-11-30", release);
        string help = CourseMenuText.AppendRelease(new string('x', 120), release, 120);
        Assert.Equal(120, help.Length);
        Assert.EndsWith("... (v02-beta - 2026-11-30)", help);
        Assert.Equal("Ride the ridge. (v02-beta - 2026-11-30)", CourseMenuText.AppendRelease("Ride the ridge.", release, 120));
    }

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

        byte[] first = CourseMenuText.Replace(source, new Dictionary<int, string>
        {
            [3277] = "Glacier Ridge by Ada", [3613] = "Glacier Ridge", [238] = "Ride the ridge (v2 - 2026-11-29)",
        });
        byte[] second = CourseMenuText.Replace(first, new Dictionary<int, string> { [3280] = "New venue", [3646] = "" });
        Assert.Equal("Glacier Ridge by Ada", Read(3277));
        Assert.Equal("Glacier Ridge", Read(3613));
        Assert.Equal("Ride the ridge (v2 - 2026-11-29)", Read(238));
        Assert.Equal("New venue", Read(3280));
        Assert.Equal("Retail", Read(3646));
        Assert.Equal("Retail", Read(0));
        Assert.Equal(second.Length - header, BinaryPrimitives.ReadInt32LittleEndian(second.AsSpan(header + 4)));
        Assert.Throws<InvalidDataException>(() => CourseMenuText.Replace(source[..table],
            new Dictionary<int, string> { [3277] = "Venue" }));
        string Read(int id)
        {
            int index = BinaryPrimitives.ReadInt32LittleEndian(second.AsSpan(table + id * 4));
            return Encoding.Unicode.GetString(second, header + index, second.Length - header - index).Split('\0')[0];
        }
    }
}
