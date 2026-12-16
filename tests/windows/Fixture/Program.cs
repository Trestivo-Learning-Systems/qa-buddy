internal static class Program
{
    const string Title = "QA sample";
    static readonly string Mode = Environment.GetEnvironmentVariable("QA_BUDDY_FIXTURE_MODE") ?? "main";

    static void CountActions(Control control)
    {
        if (control is Button)
            control.Click += (_, _) => {
                var path = Environment.GetEnvironmentVariable("QA_BUDDY_FIXTURE_ACTIONS");
                if (!string.IsNullOrEmpty(path)) File.AppendAllText(path, "1");
            };
        foreach (Control child in control.Controls) CountActions(child);
    }

    [STAThread]
    static void Main()
    {
        ApplicationConfiguration.Initialize();
        Console.WriteLine("A synthetic startup diagnostic");
        Console.Error.WriteLine("A synthetic stderr diagnostic");
        var pidFile = Environment.GetEnvironmentVariable("QA_BUDDY_FIXTURE_PID");
        if (!string.IsNullOrEmpty(pidFile)) File.WriteAllText(pidFile, Environment.ProcessId.ToString());
        using var form = new Form { Text = Title, Name = "Main", Width = 460, Height = 420 };
        var panel = new FlowLayoutPanel { Dock = DockStyle.Fill, FlowDirection = FlowDirection.TopDown };
        form.Controls.Add(panel);
        var search = new TextBox { Name = "SearchInput", AccessibleName = "Search" };
        var status = new Label { Name = "Status", Text = Mode == "decoy" ? "decoy" : "Ready", AutoSize = true };
        var primary = new Button { Name = "Primary", Text = "Open" };
        var details = new Button { Name = "Details", Text = "Details" };
        primary.Click += (_, _) => status.Text = "Matched " + search.Text;
        details.Click += (_, _) => ShowDialog(form);
        panel.Controls.AddRange(new Control[] {
            search,
            new TextBox { Name = "PrivateInput", AccessibleName = "Secret field", UseSystemPasswordChar = true },
            primary,
            new Button { Name = "Secondary", Text = "Open" },
            new Button { Name = "Disabled", Text = "Blocked", Enabled = false },
            details,
            status
        });
        CountActions(form);
        if (Mode == "modal" || Mode == "slow")
        {
            using var splash = new Form { Text = Title, Name = "Splash", FormBorderStyle = FormBorderStyle.None };
            splash.Controls.Add(new Label { Text = "Splash" });
            using var timer = new System.Windows.Forms.Timer { Interval = Mode == "slow" ? 30000 : 600 };
            timer.Tick += (_, _) => splash.Close();
            timer.Start();
            splash.ShowDialog();
            ShowDialog(form);
        }
        form.Shown += (_, _) => {
            if (Mode == "ambiguous")
            {
                var other = new Form { Text = Title, Name = "Other" };
                other.Controls.Add(new Button { Name = "OtherControl", Text = "Other" });
                other.Show();
            }
            form.Activate();
        };
        Application.Run(form);
        Console.WriteLine("A synthetic shutdown diagnostic");
    }

    static void ShowDialog(Form owner)
    {
        using var dialog = new Form { Name = "Login", Text = Title, Width = 420 };
        var panel = new FlowLayoutPanel { Dock = DockStyle.Fill };
        dialog.Controls.Add(panel);
        var cancel = new Button { Name = "Cancel", Text = "Cancel", DialogResult = DialogResult.Cancel };
        using var delay = new System.Windows.Forms.Timer { Interval = 350 };
        delay.Tick += (_, _) => {
            delay.Stop();
            panel.Controls.AddRange(new Control[] {
                new Label { Text = "Synthetic modal", Name = "ModalMarker", AutoSize = true },
                new TextBox { Name = "PrivateInput", AccessibleName = "Secret field", UseSystemPasswordChar = true },
                new Button { Name = "DialogFirst", Text = "Open" },
                new Button { Name = "DialogSecond", Text = "Open" },
                cancel,
            });
            CountActions(dialog);
        };
        dialog.Shown += (_, _) => { dialog.Activate(); delay.Start(); };
        dialog.ShowDialog(owner);
    }
}
