using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text.Json;
using System.Text.Json.Serialization;
using FlaUI.Core;
using FlaUI.Core.AutomationElements;
using FlaUI.Core.Capturing;
using FlaUI.Core.Definitions;
using FlaUI.Core.Input;
using FlaUI.UIA3;

// A local stdin/stdout boundary lets a runner supervise this process without opening a network port.
// It automates only the application it launches; it deliberately has no global keyboard or desktop hooks.
using var agent = new DesktopAgent();
var options = new JsonSerializerOptions
{
    PropertyNameCaseInsensitive = true,
    PropertyNamingPolicy = JsonNamingPolicy.CamelCase,
};
options.Converters.Add(new JsonStringEnumConverter());

string? line;
while ((line = Console.ReadLine()) is not null)
{
    Response response;
    try
    {
        var command = JsonSerializer.Deserialize<Command>(line, options)
                      ?? throw new InvalidOperationException("JSON command required.");
        response = await agent.Handle(command);
    }
    catch (Exception error)
    {
        response = Response.Fail(error.Message);
    }
    Console.WriteLine(JsonSerializer.Serialize(response, options));
    Console.Out.Flush();
}

sealed class DesktopAgent : IDisposable
{
    private readonly UIA3Automation _automation = new();
    private FlaUI.Core.Application? _application;
    private Window? _window;

    public async Task<Response> Handle(Command command)
    {
        return command.Op?.Trim().ToLowerInvariant() switch
        {
            "launch" => await Launch(command.Path),
            "snapshot" => Snapshot(),
            "click" => Click(command.Name),
            "fill" => Fill(command.Name, command.Value),
            "enter" => Enter(command.Name),
            "screenshot" => Screenshot(command.Path),
            "point" => Point(command.X, command.Y),
            "close" => Close(),
            _ => Response.Fail("Unsupported op. Use launch, snapshot, click, fill, enter, screenshot, point, or close."),
        };
    }

    private async Task<Response> Launch(string? path)
    {
        if (_application is not null) throw new InvalidOperationException("Close the current app before launching another one.");
        var fullPath = RequireAllowedExecutable(path);
        _application = FlaUI.Core.Application.Launch(fullPath);
        for (var attempt = 0; attempt < 100; attempt++)
        {
            await Task.Delay(100);
            _window = _application.GetMainWindow(_automation);
            if (_window is not null) return Snapshot();
        }
        CloseOwnedProcess();
        throw new InvalidOperationException("The launched application did not expose a main window within 10 seconds.");
    }

    private Response Snapshot()
    {
        var window = RequireWindow();
        var controls = window.FindAllDescendants()
            .Where(element => !string.IsNullOrWhiteSpace(element.Name) && IsVisible(element))
            .Select(element => new Control(element.Name.Trim(), Role(element.ControlType)))
            .DistinctBy(control => new { control.Name, control.Role })
            .Take(200)
            .ToArray();
        var text = string.Join("\n", controls.Select(control => control.Name));
        return Response.Success(text, controls);
    }

    private Response Click(string? name)
    {
        EnsureOwnedForeground();
        var element = FindNamed(name);
        if (element.Patterns.Invoke.IsSupported) element.Patterns.Invoke.Pattern.Invoke();
        else if (element.Patterns.SelectionItem.IsSupported) element.Patterns.SelectionItem.Pattern.Select();
        else
        {
            element.Focus();
            using (Keyboard.Pressing(FlaUI.Core.WindowsAPI.VirtualKeyShort.RETURN)) { }
        }
        return Response.Success();
    }

    private Response Fill(string? name, string? value)
    {
        if (value is null) throw new InvalidOperationException("fill requires value.");
        EnsureOwnedForeground();
        var element = FindNamed(name);
        if (element.Properties.IsPassword.ValueOrDefault) throw new InvalidOperationException("fill refuses password controls.");
        if (!element.Patterns.Value.IsSupported) throw new InvalidOperationException("The named control does not support a safe value operation.");
        element.Patterns.Value.Pattern.SetValue(value);
        return Response.Success();
    }

    private Response Enter(string? name)
    {
        EnsureOwnedForeground();
        FindNamed(name).Focus();
        using (Keyboard.Pressing(FlaUI.Core.WindowsAPI.VirtualKeyShort.RETURN)) { }
        return Response.Success();
    }

    private Response Screenshot(string? path)
    {
        EnsureOwnedForeground();
        var destination = RequireAllowedScreenshot(path);
        var capture = RequireWindow().Capture();
        capture.Save(destination);
        return Response.Success(path: destination);
    }

    private Response Point(int? x, int? y)
    {
        if (x is null || y is null || x < 0 || y < 0) throw new InvalidOperationException("point requires non-negative x and y.");
        EnsureOwnedForeground();
        var bounds = RequireWindow().BoundingRectangle;
        if (x >= bounds.Width || y >= bounds.Height) throw new InvalidOperationException("Point is outside the current application window.");
        Mouse.Click(new System.Drawing.Point(bounds.Left + x.Value, bounds.Top + y.Value), MouseButton.Left);
        return Response.Success();
    }

    private Response Close()
    {
        CloseOwnedProcess();
        return Response.Success();
    }

    private void CloseOwnedProcess()
    {
        if (_application is not null)
        {
            using var process = Process.GetProcessById(_application.ProcessId);
            if (!process.HasExited)
            {
                _application.Close();
                if (!process.WaitForExit(3000)) process.Kill();
            }
        }
        _window = null;
        _application = null;
    }

    private Window RequireWindow() => _window ?? throw new InvalidOperationException("Launch an allowed application first.");

    private void EnsureOwnedForeground()
    {
        if (_application is null) throw new InvalidOperationException("Launch an allowed application first.");
        var foreground = GetForegroundWindow();
        GetWindowThreadProcessId(foreground, out var processId);
        if (foreground == IntPtr.Zero || processId != _application.ProcessId)
            throw new InvalidOperationException("The launched application must be the foreground window before input or capture.");
    }

    private AutomationElement FindNamed(string? name)
    {
        if (string.IsNullOrWhiteSpace(name)) throw new InvalidOperationException("A visible control name is required.");
        var matches = RequireWindow().FindAllDescendants()
            .Where(element => IsVisible(element) && string.Equals(element.Name?.Trim(), name.Trim(), StringComparison.Ordinal))
            .Take(2).ToArray();
        return matches.Length switch
        {
            1 => matches[0],
            0 => throw new InvalidOperationException("No visible control with that exact name was found. Use snapshot first."),
            _ => throw new InvalidOperationException("More than one visible control has that name. Use a unique accessible name."),
        };
    }

    private static bool IsVisible(AutomationElement element) => !element.Properties.IsOffscreen.ValueOrDefault && element.BoundingRectangle.Width > 0;
    private static string Role(ControlType type) => type == ControlType.Button ? "button" : type == ControlType.Edit ? "input" : "text";

    private static string RequireAllowedExecutable(string? path)
    {
        if (string.IsNullOrWhiteSpace(path) || !Path.IsPathFullyQualified(path) || !path.EndsWith(".exe", StringComparison.OrdinalIgnoreCase))
            throw new InvalidOperationException("launch requires an absolute .exe path.");
        var full = Path.GetFullPath(path);
        if (!File.Exists(full)) throw new InvalidOperationException("Application executable was not found.");
        var roots = (Environment.GetEnvironmentVariable("QA_BUDDY_DESKTOP_ALLOWLIST") ?? "")
            .Split(';', StringSplitOptions.TrimEntries | StringSplitOptions.RemoveEmptyEntries)
            .Select(Path.GetFullPath).ToArray();
        if (roots.Length == 0 || !roots.Any(root => full.StartsWith(root.TrimEnd(Path.DirectorySeparatorChar) + Path.DirectorySeparatorChar, StringComparison.OrdinalIgnoreCase)))
            throw new InvalidOperationException("Set QA_BUDDY_DESKTOP_ALLOWLIST to the application's installation directory before launch.");
        return full;
    }

    private static string RequireAllowedScreenshot(string? path)
    {
        var root = Environment.GetEnvironmentVariable("QA_BUDDY_DESKTOP_ARTIFACTS");
        if (string.IsNullOrWhiteSpace(root)) throw new InvalidOperationException("Set QA_BUDDY_DESKTOP_ARTIFACTS before saving screenshots.");
        if (string.IsNullOrWhiteSpace(path) || !Path.IsPathFullyQualified(path) || !path.EndsWith(".png", StringComparison.OrdinalIgnoreCase))
            throw new InvalidOperationException("screenshot requires an absolute .png path.");
        var allowed = Path.GetFullPath(root).TrimEnd(Path.DirectorySeparatorChar) + Path.DirectorySeparatorChar;
        var full = Path.GetFullPath(path);
        if (!full.StartsWith(allowed, StringComparison.OrdinalIgnoreCase)) throw new InvalidOperationException("Screenshot path must be inside QA_BUDDY_DESKTOP_ARTIFACTS.");
        Directory.CreateDirectory(allowed);
        return full;
    }

    public void Dispose()
    {
        CloseOwnedProcess();
        _automation.Dispose();
    }

    [DllImport("user32.dll")]
    private static extern IntPtr GetForegroundWindow();

    [DllImport("user32.dll")]
    private static extern uint GetWindowThreadProcessId(IntPtr hWnd, out int processId);
}

sealed record Command(string? Op, string? Path, string? Name, string? Value, int? X, int? Y);
sealed record Control(string Name, string Role);
sealed record Response(bool Ok, string? Error = null, string? Text = null, Control[]? Controls = null, string? Path = null)
{
    public static Response Success(string? text = null, Control[]? controls = null, string? path = null) => new(true, null, text, controls, path);
    public static Response Fail(string error) => new(false, error);
}
