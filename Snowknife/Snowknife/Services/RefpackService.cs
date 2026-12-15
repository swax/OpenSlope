namespace Snowknife.Services;

/// <summary>RefPack (EA LZ77) streams for course archive members, with 24- or 32-bit decoded sizes.</summary>
internal sealed class RefpackService
{
    // A fast hash-chain encoder for regenerated members. Preserve unedited members with big-create --store.
    public int Refpack(string[] args)
    {
        if (args.Length < 3) { Log.Error("refpack needs <in> <out>"); return 1; }
        byte[] raw = File.ReadAllBytes(args[1]);
        byte[] packed = Compress(raw);
        Directory.CreateDirectory(Path.GetDirectoryName(Path.GetFullPath(args[2]))!);
        File.WriteAllBytes(args[2], packed);
        Log.Info($"RefPack: {raw.Length:n0} -> {packed.Length:n0} bytes ({100.0 * packed.Length / Math.Max(1, raw.Length):f1}%)");
        return 0;
    }

    // The high flag bit selects a four-byte big-endian decoded size. The command stream is identical.
    public byte[] Compress(byte[] src)
    {
        int n = src.Length;
        bool wide = n > 0xFFFFFF;
        var o = new List<byte>(n / 2 + 16) { wide ? (byte)0x90 : (byte)0x10, 0xFB };
        if (wide) o.Add((byte)(n >> 24));
        o.Add((byte)(n >> 16));
        o.Add((byte)(n >> 8));
        o.Add((byte)n);

        const int MAX_DIST = 131072, HASH_SIZE = 1 << 16, MAX_CHAIN = 64;
        int[] head = new int[HASH_SIZE];
        // Only candidates in the last 128 KiB can be encoded. Keep the chain bounded even for large banks.
        int[] prev = new int[Math.Min(MAX_DIST, n)];
        Array.Fill(head, -1);
        int Hash(int i) => ((src[i] << 10) ^ (src[i + 1] << 5) ^ src[i + 2]) & (HASH_SIZE - 1);

        // emit [from, from+len) as form-4 literal runs (multiples of 4, <=112); return the 0-3 leftover
        int EmitRuns(int from, int len)
        {
            int i = from, rem = len;
            while (rem >= 4)
            {
                int chunk = Math.Min(112, rem & ~3);
                o.Add((byte)(0xE0 | ((chunk - 4) >> 2)));
                for (int k = 0; k < chunk; k++) o.Add(src[i + k]);
                i += chunk; rem -= chunk;
            }
            return rem;
        }
        // command bytes, then `litCount` (0-3) literals copied from litFrom, then the implicit back-ref
        void EmitMatch(int litFrom, int litCount, int len, int dist)
        {
            int d = dist - 1;
            if (dist <= 1024 && len <= 10) // form 1
            {
                o.Add((byte)((litCount & 3) | (((len - 3) & 7) << 2) | (((d >> 8) & 3) << 5)));
                o.Add((byte)(d & 0xFF));
            }
            else if (dist <= 16384 && len <= 67) // form 2
            {
                o.Add((byte)(0x80 | ((len - 4) & 0x3F)));
                o.Add((byte)(((litCount & 3) << 6) | ((d >> 8) & 0x3F)));
                o.Add((byte)(d & 0xFF));
            }
            else // form 3
            {
                int ml = len - 5;
                o.Add((byte)(0xC0 | (litCount & 3) | (((ml >> 8) & 3) << 2) | (((d >> 16) & 1) << 4)));
                o.Add((byte)((d >> 8) & 0xFF));
                o.Add((byte)(d & 0xFF));
                o.Add((byte)(ml & 0xFF));
            }
            for (int k = 0; k < litCount; k++) o.Add(src[litFrom + k]);
        }
        static bool Encodable(int len, int dist) =>
            (len >= 3 && len <= 10 && dist <= 1024) ||
            (len >= 4 && len <= 67 && dist <= 16384) ||
            (len >= 5 && len <= 1028 && dist <= 131072);
        static int CapLen(int len, int dist) // longest length encodable for this distance
        {
            int cap = 0;
            if (dist <= 1024) cap = Math.Max(cap, Math.Min(len, 10));
            if (dist <= 16384) cap = Math.Max(cap, Math.Min(len, 67));
            if (dist <= 131072) cap = Math.Max(cap, Math.Min(len, 1028));
            return cap;
        }

        int pos = 0, litStart = 0;
        while (pos < n)
        {
            int bestLen = 0, bestDist = 0;
            if (pos + 3 <= n)
            {
                int cand = head[Hash(pos)], chain = 0, maxLen = Math.Min(1028, n - pos);
                while (cand >= 0 && chain < MAX_CHAIN)
                {
                    int dist = pos - cand;
                    if (dist > MAX_DIST) break;
                    int l = 0;
                    while (l < maxLen && src[cand + l] == src[pos + l]) l++;
                    if (l >= 3 && l > bestLen && Encodable(l, dist)) { bestLen = l; bestDist = dist; }
                    if (bestLen == maxLen) break;
                    cand = prev[cand % MAX_DIST]; chain++;
                }
            }
            if (bestLen >= 3)
            {
                int len = CapLen(bestLen, bestDist);
                int r = EmitRuns(litStart, pos - litStart);
                EmitMatch(pos - r, r, len, bestDist);
                for (int end = pos + len; pos < end; pos++) if (pos + 3 <= n) { int hh = Hash(pos); prev[pos % MAX_DIST] = head[hh]; head[hh] = pos; }
                litStart = pos;
            }
            else
            {
                if (pos + 3 <= n) { int hh = Hash(pos); prev[pos % MAX_DIST] = head[hh]; head[hh] = pos; }
                pos++;
            }
        }
        int rr = EmitRuns(litStart, n - litStart);
        o.Add((byte)(0xFC | (rr & 3)));
        for (int k = 0; k < rr; k++) o.Add(src[n - rr + k]);
        return o.ToArray();
    }

    // [Trailmap: 200-refpack-header, 200-refpack-commands] The library's C0FB extractor only
    // dispatches 10 FB. Decode both widths here with the same per-member limit as the native reader.
    internal static byte[] Decompress(ReadOnlySpan<byte> data)
    {
        if (data.Length < 5 || data[0] is not (0x10 or 0x90) || data[1] != 0xFB)
            throw new InvalidDataException("Invalid RefPack header.");
        int header = data[0] == 0x90 ? 6 : 5;
        if (data.Length < header) throw new InvalidDataException("Truncated RefPack size.");
        uint size = 0;
        for (int i = 2; i < header; i++) size = (size << 8) | data[i];
        if (size > 128 * 1024 * 1024) throw new InvalidDataException("RefPack member exceeds 128 MiB.");
        byte[] output = new byte[size];
        int pos = 0;
        data = data[header..];
        while (!data.IsEmpty)
        {
            int a = data[0];
            int command = a < 0x80 ? 2 : a < 0xC0 ? 3 : a < 0xE0 ? 4 : 1;
            if (data.Length < command) throw new InvalidDataException("Truncated RefPack command.");
            int literals = a & 3, distance = 0, length = 0;
            switch (command)
            {
                case 2:
                    distance = ((a & 0x60) << 3) + data[1] + 1;
                    length = ((a & 0x1C) >> 2) + 3;
                    break;
                case 3:
                    literals = data[1] >> 6;
                    distance = ((data[1] & 0x3F) << 8) + data[2] + 1;
                    length = (a & 0x3F) + 4;
                    break;
                case 4:
                    distance = ((a & 0x10) << 12) + (data[1] << 8) + data[2] + 1;
                    length = ((a & 0x0C) << 6) + data[3] + 5;
                    break;
                case 1 when a < 0xFC:
                    literals = (a & 0x1F) * 4 + 4;
                    break;
            }
            if (command + literals > data.Length || literals + length > output.Length - pos)
                throw new InvalidDataException("RefPack command exceeds the member bounds.");
            data.Slice(command, literals).CopyTo(output.AsSpan(pos));
            data = data[(command + literals)..];
            pos += literals;
            if (distance > pos) throw new InvalidDataException("RefPack match precedes the start of the member.");
            // The match can overlap itself (e.g. a single byte repeated 1028 times).
            for (int end = pos + length; pos < end; pos++) output[pos] = output[pos - distance];
            if (a >= 0xFC && pos == output.Length) return output;
            if (a >= 0xFC) break;
        }
        throw new InvalidDataException("RefPack member ended without a matching decoded size.");
    }
}
