using System;
using System.Windows;
using System.Windows.Automation;
using System.Windows.Controls;

internal static class Program
{
    [STAThread]
    static void Main()
    {
        var button = new Button { Content = "Reload" };
        AutomationProperties.SetAutomationId(button, "Reload");
        button.Click += (_, _) => {
            var path = Environment.GetEnvironmentVariable("QA_BUDDY_FIXTURE_ACTIONS");
            if (!string.IsNullOrEmpty(path)) System.IO.File.AppendAllText(path, "1");
        };
        var window = new Window { Title = "QA sample", Width = 320, Height = 220, Content = button };
        AutomationProperties.SetAutomationId(window, "Shell");
        window.Loaded += (_, _) => window.Activate();
        new Application().Run(window);
    }
}
