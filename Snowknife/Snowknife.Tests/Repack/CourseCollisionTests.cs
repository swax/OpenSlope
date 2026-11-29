using System.Numerics;
using Snowknife.Engine;
using Snowknife.Repack;
using SSX_Library.FileHandlers.LevelFiles.Tricky.PS2;

namespace Snowknife.Tests.Repack;

public sealed class CourseCollisionTests
{
    [Fact]
    public void RepairsDegenerateFacesAndMissingBodiesWithoutMovingInstanceOrModelIndices()
    {
        var valid = new Vector4(0, 0, 1, 0);
        var invalid = new Vector4(float.NaN, float.NaN, float.NaN, 0);
        var course = new SSFHandler
        {
            CollisonModelPointers =
            [
                new() { Models = [Mesh([0, 0, 0, 0, 1, 2, 1, 1, 2], [invalid, valid, valid])] },
                new() { Models = [Mesh([0, 1, 1], [invalid])] },
            ],
            PhysicsHeaders = [new() { PhysicsDatas = [] }],
            ObjectProperties =
            [
                Properties(NativeCollisionMode.TriangleProxy, model: 0),
                Properties(NativeCollisionMode.TriangleProxy, model: 1),
                Properties(NativeCollisionMode.PhysicsBodySpheres, physics: -1),
                Properties(NativeCollisionMode.PhysicsBodySpheres, physics: 0),
            ],
            InstanceState = [2, 0, 1, 3, 2],
        };

        Assert.Equal((3, 1, 2), CourseCollision.Repair(course));
        using var temp = new TempDir();
        string file = temp.File("course.ssf");
        course.Save(file);
        var rebuilt = new SSFHandler();
        rebuilt.Load(file);

        Assert.Equal(new[] { 2, 0, 1, 3, 2 }, rebuilt.InstanceState);
        var remaining = Assert.Single(rebuilt.CollisonModelPointers[0].Models);
        Assert.Equal(1, remaining.FaceCount);
        Assert.Equal(new[] { 0, 1, 2 }, remaining.Index);
        Assert.Equal(valid, Assert.Single(remaining.FaceNormals));
        Assert.Empty(rebuilt.CollisonModelPointers[1].Models);
        Assert.Equal(NativeCollisionMode.TriangleProxy, rebuilt.ObjectProperties[0].CollsionMode);
        Assert.Equal(0, rebuilt.ObjectProperties[0].CollisonModelIndex);
        Assert.Equal(NativeCollisionMode.BoundingBox, rebuilt.ObjectProperties[1].CollsionMode);
        Assert.Equal(-1, rebuilt.ObjectProperties[1].CollisonModelIndex);
        Assert.Equal(NativeCollisionMode.BoundingBox, rebuilt.ObjectProperties[2].CollsionMode);
        Assert.Equal(160, rebuilt.ObjectProperties[2].BitFlags);
        Assert.Equal(NativeCollisionMode.PhysicsBodySpheres, rebuilt.ObjectProperties[3].CollsionMode);
        Assert.Equal(0, rebuilt.ObjectProperties[3].PhysicsIndex);
        Assert.Equal((0, 0, 0), CourseCollision.Repair(rebuilt));
    }

    private static SSFHandler.CollisonModel Mesh(List<int> indices, List<Vector4> normals) => new()
    {
        Vertices = [new(0, 0, 0, 1), new(1, 0, 0, 1), new(0, 1, 0, 1)],
        Index = indices,
        FaceNormals = normals,
    };

    private static SSFHandler.ObjectPropertiesStruct Properties(int mode, int model = -1, int physics = -1) => new()
    {
        CollsionMode = mode,
        CollisonModelIndex = model,
        PhysicsIndex = physics,
        BitFlags = 160,
    };
}
