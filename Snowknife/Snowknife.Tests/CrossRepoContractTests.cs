using Snowknife.Bundle;

namespace Snowknife.Tests;

/// <summary>Check the bundle and schema agreements shared by Snowknife and Slopesmith.</summary>
public class CrossRepoContractTests
{
    static readonly string Root = FindRepoRoot();

    /// <summary>Walk up to the toolkit root, marked by <c>.gitmodules</c> — see the note on
    /// <see cref="EndToEnd.E2E"/>'s copy for why a project file is the wrong marker here.</summary>
    static string FindRepoRoot()
    {
        DirectoryInfo? directory = new(AppContext.BaseDirectory);
        while (directory != null)
        {
            if (File.Exists(Path.Combine(directory.FullName, ".gitmodules"))) return directory.FullName;
            directory = directory.Parent;
        }
        throw new InvalidOperationException("Could not locate the OpenSlope root from the test assembly.");
    }

    static string Source(string relativePath)
    {
        string path = Path.Combine(Root, relativePath.Replace('/', Path.DirectorySeparatorChar));
        Assert.True(File.Exists(path),
            $"{relativePath}: contract subject no longer exists - retire or re-point this check");
        return File.ReadAllText(path);
    }

    static void Contains(string relativePath, params string[] required)
    {
        string source = Source(relativePath);
        foreach (string token in required)
            Assert.True(source.Contains(token, StringComparison.Ordinal),
                $"{relativePath}: missing contract token '{token}'");
    }

    // ---- the bundle side ----

    [Fact]
    public void TheBundleStillDeclaresVersionThree()
    {
        // Behavioural: the manifest type is in this assembly, so its default is checkable directly. The
        // schema's matching `"const": 3` is proven by ContractValidationTests.
        Assert.Equal(3, new BundleManifest().BundleVersion);
    }

    [Fact]
    public void PropNormalsAreTransformedByTheInverseTransposeOfThePlacement()
    {
        // Non-uniform prop scale is common; transforming a normal by the placement matrix itself shears it,
        // and the lighting error that follows looks like a texture problem.
        Contains("Snowknife/Snowknife/Export/PropsExporter.cs",
            "mesh.Normals", "Matrix4x4.Transpose(invWorld)", "t.Vn[k]");
    }

    [Fact]
    public void AnInstanceStillCarriesThreeLightVectors()
    {
        Contains("Snowknife/Snowknife/Bundle/SsxInstance.cs", "LightVector1", "LightVector2", "LightVector3");
    }

    [Fact]
    public void TheManifestStillCarriesThreeLightKeysAndDirections()
    {
        Contains("Snowknife/Snowknife/Bundle/BundleManifest.cs",
            "Key1", "Key2", "Key3", "Direction1", "Direction2", "Direction3");
    }

    [Fact]
    public void TheSchemaAgreesWithTheManifestOnTheLightingFields()
    {
        Contains("Snowknife/Snowknife/schemas/bundle/bundle-manifest-v3.schema.json",
            "\"BundleVersion\": { \"const\": 3 }", "\"Key1\"", "\"Direction3\"", "\"RestScale\"");
    }

    [Fact]
    public void MaterialResolutionStillGoesThroughTheAuthoredPolicy()
    {
        Contains("Snowknife/Snowknife/Bundle/MaterialBundle.cs", "AuthoredMaterialPolicy.StripObjectSuffix(s)");
        Contains("Snowknife/Snowknife/Bundle/TextureBundle.cs",
            "AuthoredMaterialPolicy.UsesPixelAlpha(m.MaterialName)", "authoredPixelAlpha.Contains(name)");
    }

    [Fact]
    public void TheBundleClassifiesAgainstTheEffectInstances()
    {
        Contains("Snowknife/Snowknife/Bundle/BundleExporter.cs", "Classify(levelDir, effectInstances");
    }

    [Fact]
    public void AnimatedPropSegmentsStillCarryTheirRestScale()
    {
        Contains("Snowknife/Snowknife/Bundle/AnimatedPropsBundle.cs", "RestScale = ObjectScale(mo)");
    }

    // ---- Origin.json: one map contract, two producers, and a gate that fails open if they drift ----

    [Fact]
    public void BothProducersWriteTheSameMapOriginContract()
    {
        // `snowknife import` writes this for an extract and Slopesmith's export writes it for an authored
        // mountain, with no compiler link between them. A rename on either side produces a file the other's
        // reader rejects — and Slopesmith's reader resolves a rejected record to "retail", so the whole
        // authored half of a library would silently lock rather than fail visibly.
        Contains("Snowknife/Snowknife/Services/MapOrigin.cs",
            "openslope-origin/v1", "\"Origin.json\"", "RetailOrigin = \"retail\"",
            "SlopesmithOrigin = \"slopesmith\"", "RetailExtractReason = \"retail-extract\"");
        Contains("Slopesmith/src/core/export/origin.ts",
            "MAP_ORIGIN_FILE = 'Origin.json'", "MAP_ORIGIN_SCHEMA = 'openslope-origin/v1'",
            "'retail' | 'slopesmith'", "RETAIL_EXTRACT_REASON = 'retail-extract'");
        Contains("Snowknife/Snowknife/schemas/course/origin-v1.schema.json",
            "\"const\": \"openslope-origin/v1\"", "\"enum\": [\"retail\", \"slopesmith\"]",
            "\"RetailData\"", "\"Reasons\"", "\"Course\"");
    }

    [Fact]
    public void TheImportWritesAndValidatesTheOriginContract()
    {
        // A folder with no Origin.json is read as retail by every consumer, so a missing write is invisible on
        // an extract and wrong on nothing — until the day an authored folder relies on the same writer.
        Contains("Snowknife/Snowknife/Services/LevelPipelineService.cs",
            "TrickyCourse.Id(levelName)", "MapOrigin.ForRetailExtract(courseId)", "ContractKind.OriginV1");
        Contains("Slopesmith/src/core/export/folder.ts", "authoredOrigin(provenance)", "MAP_ORIGIN_FILE");
    }

    [Fact]
    public void OnlyTheRetailHalfOfProvenanceReachesTheOrigin()
    {
        // A user- reason is a rights question with its own answer (--confirm-rights). Letting one set
        // RetailData would make a mountain full of the author's own photographs need a copy of the game.
        Contains("Slopesmith/src/core/export/origin.ts", "reason.startsWith('retail-')");
    }

    // ---- the start-anchor keys: bare strings agreed across two repos ----

    [Fact]
    public void TheBundleUsesTheStartGateAndStageMarkerKeys()
    {
        // snowknife emits these placeholders as pose-only locators and the Unity importer spawns at whichever
        // locator carries them. Drift either side and the spawn silently falls back a rung, ending at the
        // course-top endpoint scan, which is 447 m out on a lap course ([Trailmap: 120-objects]).
        //
        // The GATE is the preferred anchor and the stage marker the fallback, measured rather than assumed: over
        // the eight retail courses the gate sits 2.6-2.7 m from where the AI start paths actually place the
        // riders, while the marker is 16-71 m away and up to 16 m out vertically. The marker still has to be
        // named on both sides, because it is the only one of the two that authored/test maps carry.
        Contains("Snowknife/Snowknife/Bundle/PropsBundle.cs", "\"Mdl_StartGate\"");
        Contains("Snowknife/Snowknife/Bundle/PropsBundle.cs", "\"Mdl_StageArea_Start\"");
    }

    [Fact]
    public void EveryStartGateReachesTheBundleNotJustTheFirst()
    {
        // Alaska authors two `Mdl_StartGate_*` and the one at the rider grid is not the one that comes first in
        // instance order, so a first-match-wins emit shipped the wrong gate 71 m away. The bundle carries them
        // all and BundleManifestReader.BestLocator breaks the tie on the course line.
        Contains("Snowknife/Snowknife/Bundle/PropsBundle.cs", "locators.Add(new BundleManifest.LocatorInfo");
    }

    // ---- the Slopesmith authoring side ----

    [Fact]
    public void TheAuthoredPropPoseJoinIsStillSlopesmithInternal()
    {
        // The export stamps each baked group's placement and the canonical serializer reads it back to write
        // the Instances.json rows, which is why snowknife needs no authored-specific pose path of its own.
        Contains("Slopesmith/src/core/export/folder.ts",
            "slopesmith.propPoses = propPoses", "placementSimilarity(placementMatrix(pp))");
        Contains("Slopesmith/src/core/export/canonical-props.ts",
            "joined(metadata.bakedGroups, metadata.propPoses)");
    }
}
