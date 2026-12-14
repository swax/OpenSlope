using System.Numerics;
using SSX_Library.FileHandlers.LevelFiles.Tricky;
using SSX_Library.FileHandlers.LevelFiles.Tricky.PS2;

namespace Snowknife.Repack;

/// <summary>Build the local sparkle lists after generating and aligning the world grid.</summary>
internal static class WorldGridGlints
{
    // RegenerateCentreLTG writes crossing lights for illumination but leaves the local list
    // empty. Each eligible light belongs in the local list exactly once,
    // in the XY node holding the source. See Trailmap 160, the runtime glint renderer.
    public static void Populate(LTGHandler grid, IReadOnlyList<Light> lights)
    {
        var cells = grid.mainBboxes ?? throw new InvalidDataException("Missing world grid.");
        int width = grid.nodeBoxWidth;
        if (width <= 0 || grid.nodeBoxSize <= 0 || !float.IsFinite(grid.nodeBoxSize))
            throw new InvalidDataException("Invalid world-grid node size.");

        for (int i = 0; i < lights.Count; ++i)
        {
            var light = lights[i];
            if ((light.spriteRes & 0x70) == 0) continue;
            var point = light.Position;
            var relative = (point - grid.WorldBounds1) / grid.nodeBoxSize;
            int x = (int)MathF.Floor(relative.X);
            int y = (int)MathF.Floor(relative.Y);
            // The high edge of the final cell is inclusive.
            if (point.X == grid.WorldBounds2.X) x = grid.pointerCount * width - 1;
            if (point.Y == grid.WorldBounds2.Y) y = grid.pointerListCount * width - 1;
            if ((uint)x >= (uint)(grid.pointerCount * width) || (uint)y >= (uint)(grid.pointerListCount * width))
                throw new InvalidDataException($"Glint {i} lies outside the world grid.");

            ref var cell = ref cells[x / width, y / width];
            ref var node = ref cell.nodeBBoxes[x % width, y % width];
            if (node.LightIndex.Contains(i)) continue;
            node.LightIndex.Add(i);
            node.lightCount = node.LightIndex.Count;
            ++cell.totalLightCount;
            // Keep geometry bounds on populated nodes. A node with only glints needs
            // bounds covering every lamp, including several strings in one empty cell.
            if (node.patchCount != 0 || node.instanceCount != 0 || node.instAndGemCount != 0 ||
                node.splineCount != 0 || node.particleCount != 0) continue;
            var low = point - new Vector3(50);
            var high = point + new Vector3(50);
            node.WorldBounds1 = node.Modified ? Vector3.Min(node.WorldBounds1, low) : low;
            node.WorldBounds2 = node.Modified ? Vector3.Max(node.WorldBounds2, high) : high;
            node.WorldBounds3 = (node.WorldBounds1 + node.WorldBounds2) * .5f;
            node.Modified = true;

            if (!cell.Modified)
            {
                cell.Modified = true;
                ++grid.mainBboxCount;
                --grid.mainBboxEmptyCount;
                cell.WorldBounds1 = node.WorldBounds1;
                cell.WorldBounds2 = node.WorldBounds2;
            }
            else
            {
                cell.WorldBounds1 = Vector3.Min(cell.WorldBounds1, node.WorldBounds1);
                cell.WorldBounds2 = Vector3.Max(cell.WorldBounds2, node.WorldBounds2);
            }
            cell.WorldBounds3 = (cell.WorldBounds1 + cell.WorldBounds2) * .5f;
        }
    }
}
