using System.ComponentModel;
using System.Diagnostics;

namespace Snowknife.Services;

/// <summary>Uses the OpenSlope importer shared by the player and Slopesmith.</summary>
internal static class DiscImportService
{
    public static int List(string[] args) => Run("list", args, 1);

    public static int Import(string[] args) => Run("extract", args, 3);

    private static int Run(string operation, string[] args, int argumentCount)
    {
        if (args.Length != argumentCount + 1)
        {
            Log.Error($"Unexpected arguments for {args[0]}. See snowknife help {args[0]}.");
            return 1;
        }

        string executableName = OperatingSystem.IsWindows() ? "openslope_import.exe" : "openslope_import";
        string besideSnowknife = Path.Combine(AppContext.BaseDirectory, executableName);
        string? configured = Environment.GetEnvironmentVariable("OPENSLOPE_IMPORT");
        string executable = !string.IsNullOrWhiteSpace(configured) ? Path.GetFullPath(configured)
            : File.Exists(besideSnowknife) ? besideSnowknife : executableName;
        var start = new ProcessStartInfo(executable) { UseShellExecute = false };
        start.ArgumentList.Add(operation);
        foreach (string argument in args.Skip(1))
            start.ArgumentList.Add(argument);

        try
        {
            using var process = Process.Start(start) ?? throw new InvalidOperationException("Could not start OpenSlope.");
            process.WaitForExit();
            return process.ExitCode;
        }
        catch (Win32Exception ex)
        {
            Log.Error($"Could not run {executable}. Set OPENSLOPE_IMPORT to the OpenSlope import executable. {ex.Message}");
            return 1;
        }
    }
}
