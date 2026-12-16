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
using FlaUI.UIA2;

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
    private AutomationBase? _automation;
    private string _backend = "uia3";
    private FlaUI.Core.Application? _application;
    private Window? _window;

    public async Task<Response> Handle(Command command)
    {
        return command.Op?.Trim().ToLowerInvariant() switch
        {
            "readiness" => Readiness(command.Path),
            "launch" => await Launch(command.Path, command.Backend),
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

    private static Response Readiness(string? path)
    {
        RequireAllowedExecutable(path);
        if (!Environment.UserInteractive) return Response.Fail("An interactive desktop is required.");
        var desktop = OpenInputDesktop(0, false, 0x0100);
        if (desktop == IntPtr.Zero) return Response.Fail("The input desktop is unavailable.");
        CloseDesktop(desktop);
        return Response.Success();
    }

    [DllImport("user32.dll")]
    private static extern IntPtr OpenInputDesktop(uint flags, bool inherit, uint access);

    [DllImport("user32.dll")]
    private static extern bool CloseDesktop(IntPtr desktop);

    private async Task<Response> Launch(string? path, string? backend)
    {
        if (_application is not null) throw new InvalidOperationException("Close the current app before launching another one.");
        var fullPath = RequireAllowedExecutable(path);
        _backend = backend ?? "uia3";
        _automation?.Dispose();
        _automation = _backend switch
        {
            "uia3" => new UIA3Automation(),
            "uia2" => new UIA2Automation(),
            _ => throw new InvalidOperationException("Choose uia3 or uia2."),
        };
        _application = FlaUI.Core.Application.Launch(fullPath);
        for (var attempt = 0; attempt < 100; attempt++)
        {
            await Task.Delay(100);
            _window = _application.GetMainWindow(_automation);
            if (_window is not null)
            {
                GetWindowThreadProcessId(GetForegroundWindow(), out var foreground);
                if (foreground == _application.ProcessId) return Snapshot();
            }
        }
        CloseOwnedProcess();
        throw new InvalidOperationException("The launched application did not expose a main window within 10 seconds.");
    }

    private Response Snapshot()
    {
        var window = RequireWindow();
        var visible = Visible(window).ToArray();
        var names = visible.GroupBy(c => c.Name).ToDictionary(g => g.Key, g => g.Count());
        var ids = visible.GroupBy(c => c.Id).ToDictionary(g => g.Key, g => g.Count());
        var controls = visible.Select(c =>
        {
            var role = Role(c.Element.ControlType);
            var uniqueId = c.Id.Length > 0 && ids[c.Id] == 1;
            var uniqueName = c.Name.Length > 0 && names[c.Name] == 1 && !c.Name.StartsWith("@id:");
            var selector = uniqueName ? c.Name : uniqueId ? "@id:" + c.Id : null;
            return new Control(c.Name, role, c.Id, c.Element.ControlType.ToString(),
                c.Element.Properties.IsEnabled.ValueOrDefault, selector);
        }).OrderBy(c => c.Role == "text").Take(200).ToArray();
        var text = string.Join("\n", controls.Select(control => control.Name));
        var windowIdentity = Convert.ToHexString(System.Security.Cryptography.SHA256.HashData(
            System.Text.Encoding.UTF8.GetBytes(window.Properties.ClassName.ValueOrDefault + "\n" + window.Properties.AutomationId.ValueOrDefault + "\n" + window.Name)));
        return new Response(true, Text: text, Controls: controls, Backend: _backend,
            Truncated: visible.Length > controls.Length, WindowIdentity: windowIdentity);
    }

    private IEnumerable<(AutomationElement Element, string Name, string Id)> Visible(Window window)
    {
        foreach (var e in window.FindAllDescendants())
        {
            if (e.Properties.ProcessId.ValueOrDefault != _application!.ProcessId ||
                !IsVisible(e) || e.Properties.IsPassword.ValueOrDefault) continue;
            yield return (e, e.Name?.Trim() ?? "", e.Properties.AutomationId.ValueOrDefault?.Trim() ?? "");
        }
    }

    private Response Click(string? name)
    {
        EnsureOwnedForeground();
        var element = FindNamed(name);
        if (element.Patterns.Invoke.IsSupported) element.Patterns.Invoke.Pattern.Invoke();
        else if (element.Patterns.SelectionItem.IsSupported) element.Patterns.SelectionItem.Pattern.Select();
        else if (element.Patterns.Toggle.IsSupported) element.Patterns.Toggle.Pattern.Toggle();
        else if (element.Patterns.ExpandCollapse.IsSupported) element.Patterns.ExpandCollapse.Pattern.Expand();
        else throw new InvalidOperationException("No supported activation pattern. Inspect the control or use a reviewed image step.");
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

    private Window RequireWindow()
    {
        if (_window is null || _application is null) throw new InvalidOperationException("Launch an allowed application first.");
        var handle = GetForegroundWindow();
        GetWindowThreadProcessId(handle, out var pid);
        if (pid != _application.ProcessId) throw new InvalidOperationException("Bring the launched application to the foreground.");
        // A modal dialog is often a separate top-level HWND in a legacy client.
        return _automation!.FromHandle(handle).AsWindow();
    }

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
        var key = name.Trim();
        var matches = Visible(RequireWindow())
            .Where(c => key.StartsWith("@id:", StringComparison.Ordinal)
                ? c.Id.Length > 0 && c.Id == key[4..] : c.Name == key)
            .Select(c => c.Element).Take(2).ToArray();
        return matches.Length switch
        {
            1 when matches[0].Properties.IsEnabled.ValueOrDefault => matches[0],
            1 => throw new InvalidOperationException("That control is disabled."),
            0 => throw new InvalidOperationException("No visible control with that exact name was found. Use snapshot first."),
            _ => throw new InvalidOperationException("More than one visible control has that name. Use a unique accessible name."),
        };
    }

    private static bool IsVisible(AutomationElement element) => !element.Properties.IsOffscreen.ValueOrDefault && element.BoundingRectangle.Width > 0;
    private static string Role(ControlType type) => type switch
    {
        ControlType.Button or ControlType.MenuItem or ControlType.TabItem or ControlType.TreeItem
            or ControlType.CheckBox or ControlType.RadioButton or ControlType.Hyperlink
            or ControlType.ListItem or ControlType.ComboBox => "button",
        ControlType.Edit => "input",
        _ => "text",
    };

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
        _automation?.Dispose();
    }

    [DllImport("user32.dll")]
    private static extern IntPtr GetForegroundWindow();

    [DllImport("user32.dll")]
    private static extern uint GetWindowThreadProcessId(IntPtr hWnd, out int processId);
}

sealed record Command(string? Op, string? Path, string? Name, string? Value, int? X, int? Y, string? Backend);
sealed record Control(string Name, string Role, string AutomationId, string ControlType, bool Enabled, string? Selector);
sealed record Response(bool Ok, string? Error = null, string? Text = null, Control[]? Controls = null, string? Path = null, string? Backend = null, bool Truncated = false, string? WindowIdentity = null)
{
    public static Response Success(string? text = null, Control[]? controls = null, string? path = null) => new(true, null, text, controls, path);
    public static Response Fail(string error) => new(false, error);
}
