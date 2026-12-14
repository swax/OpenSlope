using Newtonsoft.Json.Linq;
using Snowknife.Services;
using SSX_Library.FileHandlers.LevelFiles.Tricky.PS2;

namespace Snowknife.Tests.Services;

public sealed class RepackLtgStateTests
{
    [Fact]
    public void RehydratesShowoffPropsAfterPbdReloadAndLeavesDonorsAndSeparateGemsAlone()
    {
        var pbd = new PBDHandler();
        foreach (int state in new[] { -1, 0, 0, 0, 2 })
            pbd.Instances.Add(new Instance { LTGState = state });
        var rows = JArray.Parse("[{}, {'LTGState':2}, {'LTGState':1}, {}, {}]");

        RepackService.RestoreAuthoredPropLtgStates(pbd, rows, 1, 3);

        Assert.Equal(new[] { -1, 2, 0, 0, 2 }, pbd.Instances.Select(row => row.LTGState));
        Assert.Throws<InvalidDataException>(() =>
            RepackService.RestoreAuthoredPropLtgStates(pbd, rows, 3, 3));
        rows.RemoveAt(0);
        Assert.Throws<InvalidDataException>(() =>
            RepackService.RestoreAuthoredPropLtgStates(pbd, rows, 1, 3));
    }

    [Theory]
    [InlineData(2, 2)]
    [InlineData(0, 0)]
    [InlineData(-1, 0)]
    [InlineData(1, 0)]
    [InlineData(99, 0)]
    public void OnlyTheValidatedShowoffLayerSurvivesAuthoredPropNormalization(int input, int expected)
    {
        Assert.Equal(expected, RepackService.NormalizeAuthoredPropLtgState(input));
    }
}
