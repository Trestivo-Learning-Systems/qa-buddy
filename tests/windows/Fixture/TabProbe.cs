using System.Diagnostics;
using System.Windows.Automation;

// Run in a separate process so the fixture UI thread can service UIA calls.
// Query managed UIA directly, without FlaUI or the agent's diagnostics.
internal static class TabProbe
{
    public static string Inspect(int pid, string id)
    {
        using var fixture = Process.GetProcessById(pid);
        if (!string.Equals(fixture.MainModule.FileName, Environment.ProcessPath, StringComparison.OrdinalIgnoreCase))
            throw new InvalidOperationException("Expected the disposable fixture.");
        var window = AutomationElement.FromHandle(fixture.MainWindowHandle);
        var tabs = window.FindAll(TreeScope.Descendants,
            new PropertyCondition(AutomationElement.AutomationIdProperty, id));
        if (tabs.Count != 1 || tabs[0].Current.ProcessId != pid || tabs[0].Current.ControlType != ControlType.Tab)
            throw new InvalidOperationException("Expected one fixture tab control.");
        var items = tabs[0].FindAll(TreeScope.Children,
            new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.TabItem));
        if (items.Count != (id == "CustomHeaders" ? 1 : 2))
            throw new InvalidOperationException("Unexpected tab count.");

        for (int i = 0; i < items.Count; i++)
        {
            var item = items[i];
            if (item.Current.ProcessId != pid) throw new InvalidOperationException("Unexpected tab owner.");
            // Suppress UIA defaults so an absent boolean cannot look like false.
            bool Missing(AutomationProperty key) =>
                ReferenceEquals(item.GetCurrentPropertyValue(key, true), AutomationElement.NotSupported);
            if (Missing(AutomationElement.IsPasswordProperty)) return "IsPassword";
            if (Missing(AutomationElement.IsOffscreenProperty)) return "IsOffscreen";
            if (Missing(AutomationElement.IsEnabledProperty)) return "IsEnabled";
            if (Missing(AutomationElement.BoundingRectangleProperty)) return "BoundingRectangle";
            if (!item.TryGetCurrentPattern(SelectionItemPattern.Pattern, out _)) return "SelectionItem";
            if (Missing(SelectionItemPattern.IsSelectedProperty)) return "SelectionItem.IsSelected";
            if ((bool)item.GetCurrentPropertyValue(SelectionItemPattern.IsSelectedProperty) != (i == (id == "Views" ? 1 : 0)))
                throw new InvalidOperationException("Unexpected fixture selection.");
        }
        return "supported";
    }
}
