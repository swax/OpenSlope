using System.Buffers.Binary;
using System.Text;

namespace Snowknife.Formats;

/// <summary>Write a primary ISO9660 volume using the disc's PS2 directory records and path tables.
/// The IOP loader reads those records itself. Generic CD layouts can identify the game to PCSX2 yet
/// fail to open its boot ELF. Copy only live metadata and selected file extents into a new image.</summary>
internal static class TrickyDvd
{
    private const int Sector = 2048;
    private const int Primary = 16 * Sector;
    private sealed record FileEntry(string Path, uint Lba, uint Size, long Record);

    public static void Write(Stream source, string destination, Func<string, bool> keep,
                             IReadOnlyDictionary<string, Func<Stream>> replacements)
    {
        using var output = new FileStream(destination, FileMode.CreateNew, FileAccess.ReadWrite);
        byte[] buffer = new byte[64 * 1024];
        void Copy(long from, long length)
        {
            if (from < 0 || from + length > source.Length) throw new InvalidDataException("Truncated PS2 disc extent.");
            source.Position = from;
            while (length > 0)
            {
                int take = (int)Math.Min(length, buffer.Length);
                source.ReadExactly(buffer, 0, take);
                output.Write(buffer, 0, take);
                length -= take;
            }
        }

        var pvd = new byte[Sector];
        source.Position = Primary;
        source.ReadExactly(pvd);
        var terminator = new byte[Sector];
        source.ReadExactly(terminator);
        if (pvd[0] != 1 || !pvd.AsSpan(1, 5).SequenceEqual("CD001"u8) ||
            BinaryPrimitives.ReadUInt16LittleEndian(pvd.AsSpan(128)) != Sector ||
            terminator[0] != 255 || !terminator.AsSpan(1, 5).SequenceEqual("CD001"u8))
            throw new InvalidDataException("Unsupported Tricky DVD primary volume layout.");
        Copy(0, Primary + 2 * Sector);
        // UDF describes the original disc's file extents. Only advertise the newly packed ISO9660 tree.
        uint tableBytes = UInt(pvd, 132);
        foreach (int offset in new[] { 140, 144, 148, 152 })
        {
            uint lba = offset < 148 ? UInt(pvd, offset) : BinaryPrimitives.ReadUInt32BigEndian(pvd.AsSpan(offset));
            if (lba == 0) continue;
            output.Position = (long)lba * Sector;
            Copy(output.Position, tableBytes);
        }

        var files = new List<FileEntry>();
        var directories = new HashSet<uint>();
        void Directory(uint lba, uint size, string prefix)
        {
            if (!directories.Add(lba) || size is 0 or > 1024 * 1024 || (long)lba * Sector + size > source.Length)
                throw new InvalidDataException("Invalid PS2 disc directory.");
            long start = (long)lba * Sector;
            var data = new byte[size];
            source.Position = start;
            source.ReadExactly(data);
            var packed = new byte[size];
            int write = 0;
            for (int at = 0; at < data.Length;)
            {
                int length = data[at];
                if (length == 0) { at = (int)Align(at + 1); continue; }
                if (length < 34 || at + length > data.Length || 33 + data[at + 32] > length)
                    throw new InvalidDataException("Invalid ISO9660 directory record.");
                var rec = data.AsSpan(at, length);
                at += length;
                var id = rec.Slice(33, rec[32]);
                bool dot = id.Length == 1 && id[0] <= 1;
                bool dir = (rec[25] & 2) != 0;
                uint extent = UInt(rec, 2), bytes = UInt(rec, 10);
                string path = prefix + Encoding.ASCII.GetString(id).Split(';')[0];
                if (!dir && !replacements.ContainsKey(path) && !keep(path)) continue;
                if (write % Sector + length > Sector) write = (int)Align(write);
                rec.CopyTo(packed.AsSpan(write));
                if (!dir) files.Add(new FileEntry(path, extent, bytes, start + write));
                else if (!dot) Directory(extent, bytes, path + @"\");
                write += length;
            }
            output.Position = start;
            output.Write(packed);
        }
        Directory(UInt(pvd, 158), UInt(pvd, 166), "");
        long next = Align(output.Length);
        foreach (var file in files.OrderBy(f => f.Lba))
        {
            output.Position = next;
            if (replacements.TryGetValue(file.Path, out var open))
            {
                using var input = open();
                input.CopyTo(output);
            }
            else Copy((long)file.Lba * Sector, file.Size);
            long size = output.Position - next;
            Both(output, file.Record + 2, checked((uint)(next / Sector)));
            Both(output, file.Record + 10, checked((uint)size));
            next += Align(size);
        }
        if (replacements.Keys.Except(files.Select(f => f.Path), StringComparer.OrdinalIgnoreCase).Any())
            throw new InvalidDataException("A required replacement has no record on the source disc.");
        output.SetLength(next);
        Both(output, Primary + 80, checked((uint)(next / Sector)));
    }

    private static long Align(long bytes) => (bytes + Sector - 1) / Sector * Sector;
    private static uint UInt(ReadOnlySpan<byte> bytes, int at) => BinaryPrimitives.ReadUInt32LittleEndian(bytes[at..]);

    private static void Both(Stream output, long position, uint value)
    {
        Span<byte> number = stackalloc byte[8];
        BinaryPrimitives.WriteUInt32LittleEndian(number, value);
        BinaryPrimitives.WriteUInt32BigEndian(number[4..], value);
        output.Position = position;
        output.Write(number);
    }
}
