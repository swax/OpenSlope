using System.Numerics;
using Snowknife.Repack;
using SSX_Library.FileHandlers.LevelFiles.Tricky;
using SSX_Library.FileHandlers.LevelFiles.Tricky.PS2;

namespace Snowknife.Tests.Repack;

public class WorldGridOriginTests
{
    [Fact]
    public void OnlySparklingLightsHaveOneLocalEntryAndCrossingCoverageIsIndependent()
    {
        var pbd = new PBDHandler();
        var origin = new Vector3(-2500, 2500, 100);
        pbd.Patches.Add(new Patch { LowestXYZ = origin - new Vector3(25), HighestXYZ = origin + new Vector3(25) });
        foreach (int size in new[] { 0, 16, 32, 64, 256, 512, 16 })
        {
            var point = size == 64 ? origin + new Vector3(14000, 0, 0) : origin;
            pbd.lights.Add(new Light
            {
                Type = size == 32 ? 1 : 2, Position = point, spriteRes = size,
                LowestXYZ = point - new Vector3(400), HighestXYZ = point + new Vector3(400),
            });
        }
        var grid = new LTGHandler();
        grid.RegenerateCentreLTG(pbd);
        WorldGridOrigin.Align(grid);
        WorldGridGlints.Populate(grid, pbd.lights);
        WorldGridGlints.Populate(grid, pbd.lights);

        using var temp = new TempDir();
        grid.SaveLTGFile(temp.File("course.ltg"));
        var loaded = new LTGHandler();
        loaded.LoadLTG(temp.File("course.ltg"));
        var cells = loaded.mainBboxes!.Cast<LTGHandler.mainBbox>().Where(cell => cell.nodeBBoxes != null).ToArray();
        Assert.Equal(2, loaded.mainBboxCount);
        Assert.Equal(loaded.mainBboxCount, cells.Length);
        Assert.Equal(4, cells.Sum(cell => cell.totalLightCount));
        var nodes = cells.SelectMany(cell => cell.nodeBBoxes.Cast<LTGHandler.nodeBBox>()).ToArray();
        Assert.Equal(new[] { 1, 2, 3, 6 }, nodes.SelectMany(node => node.LightIndex).Order());
        var local = loaded.mainBboxes![0, 0].nodeBBoxes[3, 1];
        Assert.Equal(new[] { 1, 2, 6 }, local.LightIndex);
        Assert.Contains(4, local.LightCrossingIndex);
        Assert.Equal(new[] { 3 }, loaded.mainBboxes[2, 0].nodeBBoxes[0, 1].LightIndex);
        Assert.Equal(1, nodes.Sum(node => node.patchCount));
    }

    [Fact]
    public void GlintOnlyBoundsIncludeEveryLightInTheNodeAndCell()
    {
        var pbd = new PBDHandler();
        pbd.Patches.Add(new Patch { LowestXYZ = new Vector3(50), HighestXYZ = new Vector3(150) });
        foreach (float x in new[] { 11000f, 11700f, 15600f })
        {
            var point = new Vector3(x, 1000, 100);
            pbd.lights.Add(new Light
            {
                Type = 2, Position = point, spriteRes = 16,
                LowestXYZ = point - new Vector3(400), HighestXYZ = point + new Vector3(400),
            });
        }
        var grid = new LTGHandler();
        grid.RegenerateCentreLTG(pbd);
        WorldGridOrigin.Align(grid);
        WorldGridGlints.Populate(grid, pbd.lights);
        Assert.Equal(2, grid.mainBboxCount);
        var cell = grid.mainBboxes![1, 0];
        var first = cell.nodeBBoxes[0, 0];
        Assert.Equal(new[] { 0, 1 }, first.LightIndex);
        Assert.Equal(new[] { 2 }, cell.nodeBBoxes[2, 0].LightIndex);
        Assert.True(first.WorldBounds1.X < 11000 && first.WorldBounds2.X > 11700);
        Assert.True(cell.WorldBounds1.X < 11000 && cell.WorldBounds2.X > 15600);
        Assert.Equal((first.WorldBounds1 + first.WorldBounds2) * .5f, first.WorldBounds3);
        Assert.Equal((cell.WorldBounds1 + cell.WorldBounds2) * .5f, cell.WorldBounds3);
    }

    [Theory]
    [InlineData(-205143f, -46841f)]
    [InlineData(2317f, 1841f)]
    [InlineData(-20000f, -30000f)]
    public void RuntimeLookupFindsTheGeneratedPatchAndLights(float x, float y)
    {
        var point = new Vector3(x, y, 200);
        var pbd = new PBDHandler();
        pbd.Patches.Add(new Patch { LowestXYZ = point - new Vector3(10), HighestXYZ = point + new Vector3(10) });
        pbd.lights.Add(new Light
        {
            Type = 3, Colour = new Vector3(.3f), LowestXYZ = point - new Vector3(500), HighestXYZ = point + new Vector3(500),
        });
        var grid = new LTGHandler();
        grid.RegenerateCentreLTG(pbd);
        WorldGridOrigin.Align(grid);
        var savedLow = grid.WorldBounds1;
        WorldGridOrigin.Align(grid);
        Assert.Equal(savedLow, grid.WorldBounds1);
        using var temp = new TempDir();
        grid.SaveLTGFile(temp.File("course.ltg"));
        var loaded = new LTGHandler();
        loaded.LoadLTG(temp.File("course.ltg"));

        int mainX = (int)((point.X - loaded.WorldBounds1.X) / loaded.mainBboxSize);
        int mainY = (int)((point.Y - loaded.WorldBounds1.Y) / loaded.mainBboxSize);
        Assert.NotEqual(0, loaded.offsetList![mainX, mainY]);
        int nodeX = (int)((point.X - loaded.WorldBounds1.X - mainX * loaded.mainBboxSize) / loaded.nodeBoxSize);
        int nodeY = (int)((point.Y - loaded.WorldBounds1.Y - mainY * loaded.mainBboxSize) / loaded.nodeBoxSize);
        var node = loaded.mainBboxes![mainX, mainY].nodeBBoxes[nodeX, nodeY];
        Assert.Equal(new[] { 0 }, node.PatchIndex);
        Assert.Equal(new[] { 0 }, node.LightCrossingIndex);
        Assert.Empty(node.LightIndex);
        int entries = 0;
        foreach (var main in loaded.mainBboxes)
            if (main.nodeBBoxes != null)
                foreach (var child in main.nodeBBoxes) entries += child.PatchIndex.Count;
        Assert.Equal(1, entries); // Lighting coverage must not multiply terrain render submissions.
        Assert.Equal(point.Z - 500, loaded.WorldBounds1.Z);
        Assert.Equal(point.Z + 500, loaded.WorldBounds2.Z);
    }
}
