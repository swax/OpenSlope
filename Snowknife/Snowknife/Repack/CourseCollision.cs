using System.Numerics;
using Snowknife.Engine;
using SSX_Library.FileHandlers.LevelFiles.Tricky.PS2;

namespace Snowknife.Repack;

internal static class CourseCollision
{
    /// <summary>Remove unusable faces from regenerated collision proxies and fall back to bounds when
    /// a prop's mesh or physics body is missing. Keep the model pointers and object state indices stable.</summary>
    public static (int Faces, int EmptyParts, int BoundingBoxes) Repair(SSFHandler course)
    {
        int faces = 0, emptyParts = 0;
        foreach (var pointer in course.CollisonModelPointers)
        {
            for (int part = pointer.Models.Count - 1; part >= 0; part--)
            {
                var mesh = pointer.Models[part];
                int kept = 0;
                for (int face = 0; face < mesh.FaceNormals.Count; face++)
                {
                    int start = face * 3;
                    var normal = mesh.FaceNormals[face];
                    if (!UsableFace(mesh, start, normal)) continue;

                    mesh.FaceNormals[kept] = normal;
                    mesh.Index[kept * 3] = mesh.Index[start];
                    mesh.Index[kept * 3 + 1] = mesh.Index[start + 1];
                    mesh.Index[kept * 3 + 2] = mesh.Index[start + 2];
                    kept++;
                }

                faces += mesh.FaceNormals.Count - kept;
                if (kept == 0)
                {
                    pointer.Models.RemoveAt(part);
                    emptyParts++;
                }
                else
                {
                    mesh.FaceNormals.RemoveRange(kept, mesh.FaceNormals.Count - kept);
                    mesh.Index.RemoveRange(kept * 3, mesh.Index.Count - kept * 3);
                }
            }
        }

        int boxes = 0;
        for (int i = 0; i < course.ObjectProperties.Count; i++)
        {
            var properties = course.ObjectProperties[i];
            int body = properties.PhysicsIndex;
            int model = properties.CollisonModelIndex;
            bool missingBody = properties.CollsionMode == NativeCollisionMode.PhysicsBodySpheres
                && (body < 0 || body >= course.PhysicsHeaders.Count);
            bool lostMesh = properties.CollsionMode == NativeCollisionMode.TriangleProxy
                && model >= 0 && model < course.CollisonModelPointers.Count
                && course.CollisonModelPointers[model].Models.Count == 0;
            if (!missingBody && !lostMesh) continue;

            properties.CollsionMode = NativeCollisionMode.BoundingBox;
            properties.PhysicsIndex = -1;
            properties.CollisonModelIndex = -1;
            course.ObjectProperties[i] = properties;
            boxes++;
        }
        return (faces, emptyParts, boxes);
    }

    private static bool UsableFace(SSFHandler.CollisonModel mesh, int start, Vector4 normal)
    {
        int a = mesh.Index[start], b = mesh.Index[start + 1], c = mesh.Index[start + 2];
        if ((uint)a >= (uint)mesh.Vertices.Count || (uint)b >= (uint)mesh.Vertices.Count ||
            (uint)c >= (uint)mesh.Vertices.Count || !float.IsFinite(normal.W) || !UsableDirection(Xyz(normal)))
            return false;

        Vector3 origin = Xyz(mesh.Vertices[a]);
        return UsableDirection(Vector3.Cross(Xyz(mesh.Vertices[b]) - origin, Xyz(mesh.Vertices[c]) - origin));
    }

    private static Vector3 Xyz(Vector4 value) => new(value.X, value.Y, value.Z);

    private static bool UsableDirection(Vector3 vector)
    {
        float lengthSquared = vector.LengthSquared();
        return float.IsFinite(lengthSquared) && lengthSquared > 0;
    }
}
