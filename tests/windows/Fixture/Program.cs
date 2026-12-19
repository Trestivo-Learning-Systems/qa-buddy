internal static class Program
{
    const string Title = "QA sample";
    static readonly string Mode = Environment.GetEnvironmentVariable("QA_BUDDY_FIXTURE_MODE") ?? "main";

    static void Record(string action)
    {
        var path = Environment.GetEnvironmentVariable("QA_BUDDY_FIXTURE_ACTIONS");
        if (!string.IsNullOrEmpty(path)) File.AppendAllText(path, action);
    }

    static void CountActions(Control control)
    {
        if (control is Button) control.Click += (_, _) => Record("1");
        foreach (Control child in control.Controls) CountActions(child);
    }

    [STAThread]
    static void Main(string[] args)
    {
        if (args is ["--probe-tabs", var processId, var controlId])
        {
            Console.WriteLine(TabProbe.Inspect(int.Parse(processId), controlId));
            return;
        }
        ApplicationConfiguration.Initialize();
        if (Mode == "provider")
        {
            // Separate, same-title process with a deliberately misleading marker.
            using var browser = new Form { Text = Title };
            browser.Controls.Add(new Label { Text = "Verified operator", AutoSize = true });
            using var timer = new System.Windows.Forms.Timer { Interval = 1700 };
            timer.Tick += (_, _) => browser.Close();
            browser.Shown += (_, _) => { browser.Activate(); timer.Start(); };
            Application.Run(browser);
            return;
        }
        Console.WriteLine("A synthetic startup diagnostic");
        Console.Error.WriteLine("A synthetic stderr diagnostic");
        var pidFile = Environment.GetEnvironmentVariable("QA_BUDDY_FIXTURE_PID");
        if (!string.IsNullOrEmpty(pidFile)) File.WriteAllText(pidFile, Environment.ProcessId.ToString());
        using var form = new Form { Text = Title, Name = "Main", Width = 460, Height = 420 };
        if (Mode == "stock-tabs")
        {
            form.ClientSize = new Size(510, 280);
            var pages = new TabControl { Name = "Workspace", Dock = DockStyle.Fill };
            pages.TabPages.Add("Project list");
            pages.TabPages.Add("Project");
            pages.SelectedIndex = 0;
            form.Controls.Add(pages);
            form.Controls.Add(new Button {
                Name = "ShowProjects", Text = "Project list", Dock = DockStyle.Bottom, Height = 40
            });
            CountActions(form);
            Application.Run(form);
            return;
        }
        if (Mode is "checkpoint-button" or "checkpoint-tabs")
        {
            form.Controls.Add(new Button {
                Name = "Export", Text = "Save copy", FlatStyle = FlatStyle.System, AutoSize = true
            });
            if (Mode == "checkpoint-tabs")
            {
                var tabs = new TabControl { Name = "Options", Top = 45 };
                tabs.TabPages.Add("Save copy");
                tabs.TabPages.Add("Save");
                tabs.SelectedIndex = 0;
                form.Controls.Add(tabs);
            }
            CountActions(form);
            Application.Run(form);
            return;
        }
        var panel = new FlowLayoutPanel { Dock = DockStyle.Fill, FlowDirection = FlowDirection.TopDown };
        form.Controls.Add(panel);
        var search = new TextBox { Name = "SearchInput", AccessibleName = "Search" };
        // This controlled, visible label is used to exercise exact checkpoint
        // behavior through both UIA implementations.  It must never accept a
        // prefix as an assertion match.
        var status = new Label {
            Name = "Status", Text = Mode == "decoy" ? "decoy" : Mode == "checkpoint" ? "QA-123" : "Ready",
            AutoSize = true
        };
        var primary = new Button { Name = "Primary", Text = "Open" };
        var details = new Button { Name = "Details", Text = "Details" };
        bool placeholder = Mode == "custom";
        var results = new Label { Name = "ResultsPanel", Text = "Results loaded", Visible = false, AutoSize = true };
        if (placeholder)
        {
            search.Text = "Type here";
            search.MouseDown += (_, _) => { placeholder = false; Record("M"); };
            search.KeyPress += (_, _) => placeholder = false;
        }
        primary.Click += (_, _) => {
            if (Mode == "uncertain") Thread.Sleep(1800);
            if (Mode == "custom")
            {
                if (!placeholder && search.Text == "QA123") results.Visible = true;
                return;
            }
            status.Text = "Matched " + search.Text;
        };
        details.Click += (_, _) => ShowDialog(form);
        panel.Controls.AddRange(new Control[] {
            search,
            new TextBox { Name = "PrivateInput", AccessibleName = "Secret field", UseSystemPasswordChar = true },
            primary,
            new Button { Name = "Secondary", Text = "Open" },
            new Button { Name = "Disabled", Text = "Blocked", Enabled = false, FlatStyle = FlatStyle.System },
            details,
            status
        });
        if (Mode == "checkpoint")
        {
            form.Height = 540;
            primary.FlatStyle = FlatStyle.System;
            primary.AccessibleName = "Launch";
            var painted = new Button { Name = "Painted", Text = "Stored", FlatStyle = FlatStyle.Standard };
            painted.Paint += (_, e) => {
                e.Graphics.Clear(SystemColors.Control);
                TextRenderer.DrawText(e.Graphics, "Shown", painted.Font, painted.ClientRectangle,
                    SystemColors.ControlText, TextFormatFlags.HorizontalCenter | TextFormatFlags.VerticalCenter);
            };
            panel.Controls.Add(painted);
            var views = new TabControl { Name = "Views", AccessibleName = "Sections", Height = 90 };
            views.TabPages.Add("Overview");
            views.TabPages.Add(new TabPage("History") { AccessibleName = "Archive" });
            views.SelectedIndex = 1;
            panel.Controls.Add(views);
            var customHeaders = new TabControl {
                Name = "CustomHeaders", Height = 70, DrawMode = TabDrawMode.OwnerDrawFixed
            };
            customHeaders.TabPages.Add("HiddenLabel");
            panel.Controls.Add(customHeaders);
            panel.Controls.Add(new Button { Name = "Repeat", Text = "First", FlatStyle = FlatStyle.System });
            panel.Controls.Add(new Button { Name = "Repeat", Text = "Second", FlatStyle = FlatStyle.System });
        }
        CountActions(form);
        if (Mode is "crowded" or "custom")
        {
            // Put the identity beyond the 200-control display inventory.
            form.Width = 730;
            form.Height = 590;
            panel.Width = 160;
            panel.Dock = DockStyle.Left;
            panel.Controls.Remove(status);
            for (int index = 0; index < 215; index++)
                form.Controls.Add(new Label {
                    Name = "Cell" + index, Text = "Cell", Width = 46, Height = 20,
                    Left = 165 + (index % 10) * 50, Top = 5 + (index / 10) * 22
                });
            status.Text = "Verified operator";
            status.Location = new Point(165, 500);
            form.Controls.Add(status);
        }
        if (Mode is "custom" or "watcher")
        {
            var group = new GroupBox { Name = "OrdersGroup", Text = "Custom menu", Left = 470, Top = 484, Width = 203, Height = 55 };
            var label = new Label { Name = "OrdersLabel", Text = "Open orders", Top = 22, Left = 5, AutoSize = true };
            var orders = new Label { Name = "OrdersPanel", Text = "Orders opened", AutoSize = true, Visible = false };
            group.Controls.Add(label);
            form.Controls.Add(group);
            panel.Controls.AddRange(new Control[] { orders, results });
            label.Click += (_, _) => { Record("L"); orders.Visible = true; };
            form.KeyPreview = true;
            form.KeyDown += (_, e) => {
                if (e.KeyCode == Keys.F8) { Record("F"); orders.Visible = true; }
            };
            if (Mode == "watcher") form.Shown += (_, _) =>
                File.WriteAllText(Environment.GetEnvironmentVariable("QA_BUDDY_WATCHER_READY")!, "ready");
        }
        if (Mode is "replaced" or "extra")
        {
            primary.Click += (_, _) => {
                var next = new Form { Text = Title, Name = "Replacement", KeyPreview = true };
                next.Controls.Add(new Button { Text = "Next", Name = "Next" });
                next.KeyDown += (_, _) => Record("X");
                if (Mode == "replaced") form.Hide();
                next.Show();
                next.Activate();
            };
        }
        bool hiddenIntermediate = Mode is "hidden-intermediate" or "hidden-intermediate-unowned"
            or "hidden-intermediate-other" or "hidden-intermediate-ambiguous";
        if (hiddenIntermediate || Mode is "owned-modal" or "expired-modal" or "missing-owner" or "duplicate-owner" or "two-window"
            or "owned-modeless" or "unowned-modeless" or "other-owner-modeless"
            or "intermediate-modal" or "expired-intermediate" or "hidden-root")
        {
            status.Text = "Verified operator";
            if (Mode is "two-window" or "owned-modeless" or "unowned-modeless" or "other-owner-modeless")
            {
                form.KeyPreview = true;
                form.KeyDown += (_, e) => {
                    if (e.KeyCode != Keys.F8) return;
                    Record("F");
                    var other = new Form { Text = Title, Name = "Destination" };
                    if (Mode == "two-window")
                        other.Controls.Add(new Label { Text = "Verified operator", AutoSize = true });
                    other.Controls.Add(new Button { Text = "Panel", Name = "OrdersPanel", Top = 60 });
                    if (Mode == "owned-modeless") other.Show(form);
                    else if (Mode == "other-owner-modeless")
                    {
                        // A different hidden owner leaves two eligible windows.
                        var unrelated = new Form { Text = Title, Name = "Unrelated" };
                        other.Show(unrelated);
                    }
                    else other.Show();
                    other.Activate();
                };
            }
            else
            {
                primary.Click += (_, _) => {
                    status.Text = Mode == "missing-owner" ? "Signed out" : "Verified operator";
                    if (Mode == "duplicate-owner")
                        panel.Controls.Add(new Label { Text = "Verified operator", AutoSize = true });
                    using var modal = new Form { Text = Title, Name = "Results" };
                    modal.Controls.Add(new Label { Name = "ResultsPanel", Text = "Results loaded", AutoSize = true });
                    var add = new Button { Name = "Add", Text = "Add", Top = 45 };
                    add.Click += (_, _) => Record("X");
                    modal.Controls.Add(add);
                    if (Mode == "expired-modal")
                        modal.Controls.Add(new Label { Text = "Session expired", Top = 90, AutoSize = true });
                    if (hiddenIntermediate || Mode is "intermediate-modal" or "expired-intermediate")
                    {
                        using var unrelated = new Form { Text = Title, Name = "Unrelated" };
                        using var intermediate = new Form { Text = Title, Name = "Intermediate" };
                        intermediate.Controls.Add(new Label {
                            Text = Mode == "expired-intermediate" ? "Session expired" : "Search",
                            AutoSize = true
                        });
                        if (hiddenIntermediate)
                        {
                            // Keep the same foreground dialog and vary just the hidden form's link.
                            if (Mode == "hidden-intermediate-other")
                            {
                                _ = unrelated.Handle;
                                intermediate.Owner = unrelated;
                            }
                            else if (Mode != "hidden-intermediate-unowned") intermediate.Owner = form;
                            _ = intermediate.Handle;
                            if (Mode == "hidden-intermediate-ambiguous")
                                modal.Controls.Add(new Label {
                                    Name = "ResultsPanel", Text = "Second result", Top = 90, AutoSize = true
                                });
                        }
                        else intermediate.Show(form);
                        modal.ShowDialog(intermediate);
                    }
                    else
                    {
                        if (Mode == "hidden-root") form.Hide();
                        modal.ShowDialog(form);
                    }
                };
            }
        }
        if (Mode == "uppercase") search.CharacterCasing = CharacterCasing.Upper;
        if (Mode is "handoff" or "wrong-account")
        {
            form.Shown += async (_, _) => {
                await Task.Delay(1500);
                form.Hide();
                var start = new System.Diagnostics.ProcessStartInfo(Environment.ProcessPath!) { UseShellExecute = false };
                start.Environment["QA_BUDDY_FIXTURE_MODE"] = "provider";
                using var provider = System.Diagnostics.Process.Start(start)!;
                await provider.WaitForExitAsync();
                status.Text = Mode == "handoff" ? "Verified operator" : "Verified operator (wrong account)";
                form.Show();
                form.Activate();
            };
        }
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
