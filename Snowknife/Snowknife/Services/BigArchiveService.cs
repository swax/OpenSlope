using SSX_Library; // BIG, BigType
using System.Buffers.Binary;
using System.Text;

namespace Snowknife.Services;

/// <summary>
/// EA .BIG archive container operations. Use <see cref="Extract"/> for decoded members or
/// <see cref="RawExtractC0fb"/> to keep members
/// RefPack-compressed for a lossless, instant re-container (paired with `big-create --store`).
/// </summary>
internal sealed class BigArchiveService
{
    public int BigLs(string[] args)
    {
        if (args.Length < 2) { Log.Error("big-ls needs <big>"); return 1; }
        string big = args[1];
        Log.Info($"Type: {BIG.GetBigType(big)}");
        foreach (var m in BIG.GetMembersInfo(big))
            Log.Info($"  {m.Size,12:n0}  {m.Path}");
        return 0;
    }

    public int BigExtract(string[] args)
    {
        if (args.Length < 3) { Log.Error("big-extract needs <big> <outDir> [--raw]"); return 1; }
        string big = args[1];
        string outDir = args[2];
        bool raw = args.Contains("--raw");
        Directory.CreateDirectory(outDir);
        Log.Info($"Extracting {big} ({BIG.GetBigType(big)}) -> {outDir}{(raw ? " [raw: members kept compressed]" : "")}");
        if (raw) RawExtractC0fb(big, outDir);
        else Extract(big, outDir);
        Log.Info("Done.");
        return 0;
    }

    // Pack a folder of members back into a .BIG (the inverse of big-extract). Level archives are C0FB with
    // forward-slash member paths and RefPack-compressed members.
    public int BigCreate(string[] args)
    {
        if (args.Length < 3) { Log.Error("big-create needs <memberFolder> <out.big> [c0fb|bigf] [--store]"); return 1; }
        string folder = args[1];
        string outBig = args[2];
        bool store = args.Contains("--store"); // store members verbatim (no RefPack pass); for already-compressed input
        BigType type = args.Any(a => a.Equals("bigf", StringComparison.OrdinalIgnoreCase)) ? BigType.BIGF : BigType.C0FB;
        if (!Directory.Exists(folder)) { Log.Error($"Member folder not found: {folder}"); return 1; }

        int members = Directory.GetFiles(folder, "*", SearchOption.AllDirectories).Length;
        CreateArchive(type, folder, outBig, useCompression: !store);
        long size = new FileInfo(outBig).Length;
        Log.Info($"Packed {members} members -> {outBig} ({size:n0} bytes, {type}, {(store ? "stored verbatim" : "RefPack")})");
        return 0;
    }

    internal static void CreateArchive(BigType type, string folder, string output, bool useCompression)
    {
        if (type != BigType.C0FB)
        {
            BIG.Create(type, folder, output, useCompression, useBackslashes: false);
            return;
        }
        // [Trailmap: 200-c0fb] Only a member's start and stored size must fit in 24 bits.
        // The final payload may extend past 16 MiB. Keep the sorted directory stable even
        // when a large bank needs to come last in the data area.
        const int limit = 0xFFFFFF;
        static int Align(int n) => (n + 127) & ~127;
        var members = new List<(string Name, byte[] Bytes)>();
        int tableSize = 2; // relative to byte four, including the count
        int payloadSize = 0;
        var compressor = new RefpackService();
        foreach (string path in Directory.EnumerateFiles(folder, "*", SearchOption.AllDirectories)
                     .Order(StringComparer.OrdinalIgnoreCase))
        {
            string name = Path.GetRelativePath(folder, path).Replace('\\', '/');
            tableSize += 7 + Encoding.ASCII.GetByteCount(name);
            if (tableSize > ushort.MaxValue) throw new InvalidDataException("C0FB directory exceeds 65535 bytes.");
            long length = new FileInfo(path).Length;
            if (!useCompression && length > limit) throw SizeOverflow(name, length);
            byte[] bytes = File.ReadAllBytes(path);
            if (useCompression) bytes = compressor.Compress(bytes);
            if (bytes.Length > limit) throw SizeOverflow(name, bytes.Length);
            members.Add((name, bytes));
            payloadSize += Align(bytes.Length);
            if (payloadSize > 2 * (limit + 1)) throw OffsetOverflow();
        }

        int start = Align(4 + tableSize);
        int[] offsets = new int[members.Count];
        var order = Enumerable.Range(0, members.Count).ToList();
        if (members.Count > 0 && start + payloadSize - Align(members[^1].Bytes.Length) > limit)
        {
            int largest = order.MaxBy(i => members[i].Bytes.Length);
            order.Remove(largest);
            order.Add(largest);
        }
        foreach (int i in order)
        {
            if (start > limit) throw OffsetOverflow();
            offsets[i] = start;
            start += Align(members[i].Bytes.Length);
        }

        // Validate the whole layout before opening the destination. Never truncate a 24-bit field.
        using var stream = File.Create(output);
        Span<byte> header = stackalloc byte[6];
        BinaryPrimitives.WriteUInt16BigEndian(header, 0xC0FB);
        BinaryPrimitives.WriteUInt16BigEndian(header[2..], (ushort)tableSize);
        BinaryPrimitives.WriteUInt16BigEndian(header[4..], (ushort)members.Count);
        stream.Write(header);
        for (int i = 0; i < members.Count; i++)
        {
            Write24(offsets[i]);
            Write24(members[i].Bytes.Length);
            stream.Write(Encoding.ASCII.GetBytes(members[i].Name));
            stream.WriteByte(0);
        }
        foreach (int i in order)
        {
            stream.Position = offsets[i];
            if (members[i].Bytes.Length == 0) stream.SetLength(stream.Position);
            else stream.Write(members[i].Bytes);
        }
        void Write24(int value) => stream.Write([(byte)(value >> 16), (byte)(value >> 8), (byte)value]);
        static InvalidDataException SizeOverflow(string name, long length) => new(
            $"C0FB: {name} requires {length:n0} stored bytes, exceeding the 24-bit size limit ({limit:n0} bytes). "
            + "Reduce this member before building the archive.");
        static InvalidDataException OffsetOverflow() => new(
            "C0FB: member offsets exceed 24 bits even with the largest member last. Reduce the archive's other members.");
    }

    internal static void Extract(string bigPath, string folder)
    {
        if (BIG.GetBigType(bigPath) == BigType.C0FB) ExtractC0fb(bigPath, folder, raw: false);
        else BIG.Extract(bigPath, folder);
    }

    // Extract C0FB members WITHOUT decompressing - the stored (RefPack) bytes verbatim. Pairs with
    // `big-create --store` to re-container an archive losslessly and instantly (no RefPack pass), so a
    // repack that changes only one member never pays to recompress the other ten.
    public void RawExtractC0fb(string bigPath, string folder) => ExtractC0fb(bigPath, folder, raw: true);

    private static void ExtractC0fb(string bigPath, string folder, bool raw)
    {
        byte[] big = File.ReadAllBytes(bigPath);
        if (big.Length < 6 || big[0] != 0xC0 || big[1] != 0xFB)
            throw new InvalidDataException("Raw extract supports C0FB archives only.");
        int count = (big[4] << 8) | big[5];
        // Where extraction is allowed to write, resolved once. Every member path is checked against this
        // rather than trusted: the names come out of the ARCHIVE, and `Path.Combine` with a name that walks
        // up ("..\..\x") silently produces a path outside the folder the caller named. Retail archives never
        // do that, which is exactly why nothing would notice one that did.
        string root = Path.TrimEndingDirectorySeparator(Path.GetFullPath(folder)) + Path.DirectorySeparatorChar;
        int pos = 6;
        for (int i = 0; i < count; i++)
        {
            if (pos + 6 > big.Length)
                throw new InvalidDataException($"C0FB: the entry table ends mid-record at member {i} of {count}");
            long offset = (big[pos] << 16) | (big[pos + 1] << 8) | big[pos + 2]; pos += 3;
            long size = (big[pos] << 16) | (big[pos + 1] << 8) | big[pos + 2]; pos += 3;
            int nameStart = pos;
            while (pos < big.Length && big[pos] != 0) pos++;
            if (pos >= big.Length)
                throw new InvalidDataException($"C0FB: member {i} of {count} has an unterminated name");
            string path = System.Text.Encoding.ASCII.GetString(big, nameStart, pos - nameStart);
            pos++; // NUL terminator
            if (offset == 0 || path.Contains('*')) continue; // placeholder entry
            if (offset + size > big.Length)
                throw new InvalidDataException($"C0FB: member \"{path}\" claims {size:N0} bytes at offset "
                    + $"{offset:N0}, past the end of a {big.Length:N0}-byte archive");
            string outPath = Path.GetFullPath(Path.Combine(folder,
                path.Replace('/', Path.DirectorySeparatorChar).Replace('\\', Path.DirectorySeparatorChar)));
            if (!outPath.StartsWith(root, StringComparison.OrdinalIgnoreCase))
                throw new InvalidDataException($"C0FB: member \"{path}\" resolves to {outPath}, outside the "
                    + "extraction folder — refusing to write it");
            Directory.CreateDirectory(Path.GetDirectoryName(outPath)!);
            ReadOnlySpan<byte> data = big.AsSpan((int)offset, (int)size);
            if (!raw && data.Length >= 2 && data[0] is 0x10 or 0x90 && data[1] == 0xFB)
                data = RefpackService.Decompress(data);
            File.WriteAllBytes(outPath, data);
        }
    }
}
