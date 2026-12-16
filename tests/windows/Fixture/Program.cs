internal static class Program
{
    [STAThread]
    static void Main()
    {
        ApplicationConfiguration.Initialize();
        using var form = new Form { Text = "QA sample", Width = 460, Height = 420 };
        var panel = new FlowLayoutPanel { Dock = DockStyle.Fill, FlowDirection = FlowDirection.TopDown };
        form.Controls.Add(panel);
        var search = new TextBox { Name = "SearchInput", AccessibleName = "Search" };
        var status = new Label { Name = "Status", Text = "Ready", AutoSize = true };
        var primary = new Button { Name = "Primary", Text = "Open" };
        primary.Click += (_, _) => status.Text = "Matched " + search.Text;
        panel.Controls.AddRange(new Control[] {
            search,
            new TextBox { Name = "PrivateInput", AccessibleName = "Secret field", UseSystemPasswordChar = true },
            primary,
            new Button { Name = "Secondary", Text = "Open" },
            new Button { Name = "Disabled", Text = "Blocked", Enabled = false },
            status
        });
        form.Shown += (_, _) => form.Activate();
        Application.Run(form);
    }
}
