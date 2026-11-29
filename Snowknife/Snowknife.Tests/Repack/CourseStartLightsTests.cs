using Newtonsoft.Json.Linq;
using Snowknife.Repack;
using SSX_Library.FileHandlers.LevelFiles.Tricky.PS2;

namespace Snowknife.Tests.Repack;

public sealed class CourseStartLightsTests
{
    [Theory]
    [InlineData(false, 5, false, 3)]
    [InlineData(true, 5, false, 0)]
    [InlineData(false, 4, false, 0)]
    [InlineData(false, 5, true, 0)]
    public void RetargetsCountdownAndHideOnlyForOneVisibleAnimatedReplacement(bool originalVisible, int frames,
        bool ambiguous, int expectedChanges)
    {
        var course = new SSFHandler
        {
            Functions =
            [
                Function("CountDownStart", Node(1, 14), Node(1, 15)),
                Function("HideStartGate", Node(0, 19), Node(1, 21)),
                Function("OtherFunction", Node(1, 22)),
            ],
        };
        var instances = new JArray(
            Instance("Mdl_StartGate_1000", false),
            Instance("Mdl_StartLights_1000", originalVisible),
            Instance("PropGhost_4_Mdl_StartLights_1000", true),
            Instance("Model_5_StartLights_Backdrop", true),
            Instance("Prop_6_Mdl_StartLights_1000", true, showoffOnly: true));
        if (ambiguous) instances.Add(Instance("Import_6_Mdl_StartLights_1000", true));
        var models = JArray.Parse("[{\"ModelObjects\":[{\"MeshData\":[{\"MaterialID\":0}]}]}]");
        var materials = new JArray(new JObject { ["TextureFlipbook"] = new JArray(Enumerable.Range(0, frames)) });

        Assert.Equal(expectedChanges, CourseStartLights.Retarget(course, instances, models, materials, donorCount: 2));

        int target = expectedChanges > 0 ? 2 : 1;
        Assert.Equal(new[] { (target, 14), (target, 15) }, Targets(course.Functions[0]));
        Assert.Equal(new[] { (0, 19), (target, 21) }, Targets(course.Functions[1]));
        Assert.Equal(new[] { (1, 22) }, Targets(course.Functions[2]));
    }

    private static JObject Instance(string name, bool visible, bool showoffOnly = false) =>
        new() { ["InstanceName"] = name, ["Visable"] = visible, ["LTGState"] = showoffOnly ? 2 : 0, ["ModelID"] = 0 };

    private static SSFHandler.Function Function(string name, params SSFHandler.Effect[] effects) =>
        new() { FunctionName = name, Effects = [.. effects] };

    private static SSFHandler.Effect Node(int instance, int graph) =>
        new() { MainType = 7, Instance = new SSFHandler.InstanceEffect { InstanceIndex = instance, EffectIndex = graph } };

    private static (int, int)[] Targets(SSFHandler.Function function) =>
        function.Effects.Select(effect => (effect.Instance!.Value.InstanceIndex, effect.Instance.Value.EffectIndex)).ToArray();
}
