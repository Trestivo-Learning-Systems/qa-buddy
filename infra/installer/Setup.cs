using System.Diagnostics;
using System.IO.Compression;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Security.Cryptography;

class Setup {
    [DllImport("user32.dll", CharSet = CharSet.Unicode, ExactSpelling = true)]
    private static extern int MessageBoxW(IntPtr handle, string text, string title, uint flags);

    // Only extract the payload embedded at build time, never a file from the download directory.
    static void Install(string target) {
        if (Path.Exists(target)) throw new IOException("QA Buddy already exists here. Use Stage Update from the current installation.");
        var assembly = Assembly.GetExecutingAssembly();
        using var payload = assembly.GetManifestResourceStream("payload.zip")!;
        var expected = assembly.GetCustomAttributes<AssemblyMetadataAttribute>().Single(a => a.Key == "PayloadHash").Value;
        if (Convert.ToHexString(SHA256.HashData(payload)) != expected) throw new InvalidDataException("Invalid installer checksum.");
        payload.Position = 0;
        var parent = Directory.CreateDirectory(Path.GetDirectoryName(target)!);
        if (parent.Attributes.HasFlag(FileAttributes.ReparsePoint)) throw new IOException("Use a regular installation folder.");
        var temp = Path.Combine(parent.FullName, ".setup-" + Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(temp);
        try {
            ZipFile.ExtractToDirectory(payload, temp);
            if (!File.Exists(Path.Combine(temp, "Start QA Buddy.cmd"))) throw new InvalidDataException("Incomplete installation.");
            Directory.Move(temp, target);
        } finally {
            if (Directory.Exists(temp)) Directory.Delete(temp, true);
        }
    }

    static int Main(string[] args) {
        if (args.SequenceEqual(new[] {"--check"})) {
            var scratch = Directory.CreateTempSubdirectory();
            try {
                var target = Path.Combine(scratch.FullName, "Workspace");
                Install(target);
                if (File.Exists(Path.Combine(target, ".env"))) throw new InvalidDataException("Unexpected private settings.");
                try { Install(target); return 1; } catch (IOException) { return 0; }
            } finally { scratch.Delete(true); }
        }
        if (!OperatingSystem.IsWindows() || args.Length != 0) return 1;
        const string title = "QA Buddy Setup";
        var folder = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "QA Buddy", "Workspace");
        if (MessageBoxW(IntPtr.Zero, "Install QA Buddy for this user in " + folder +
                "?\n\nFor the first start, install Node.js 22.13 or newer and start Docker Desktop or configure PostgreSQL.", title, 0x24) != 6) return 0;
        try { Install(folder); }
        catch (Exception error) { MessageBoxW(IntPtr.Zero, error.Message, title, 0x10); return 1; }
        MessageBoxW(IntPtr.Zero, "Installed in " + folder + ".\n\nOpen Start QA Buddy.cmd in the folder that opens next. Your first start downloads the project dependencies and Chromium.", title, 0x40);
        Process.Start(new ProcessStartInfo(folder) { UseShellExecute = true });
        return 0;
    }
}
