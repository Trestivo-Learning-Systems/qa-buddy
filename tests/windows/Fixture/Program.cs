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

    // Expose an explicit BS_CHECKBOX style instead of the ambiguous default.
    sealed class BinaryCheckBox : CheckBox
    {
        protected override CreateParams CreateParams
        {
            get
            {
                var parameters = base.CreateParams;
                parameters.Style = (parameters.Style & ~0xF) | 2;
                return parameters;
            }
        }
    }

    sealed class QueryComboBox(Action show) : ComboBox
    {
        private bool fired, readClosedText;
        private int exactLookups;

        protected override void WndProc(ref Message message)
        {
            base.WndProc(ref message);
            // Arm at the dispatch boundary or after the agent reads the
            // selected caption into its 128-character buffer on closure.
            if (message.Msg == 0x158 /* CB_FINDSTRINGEXACT */) exactLookups++;
            if (message.Msg == 0x000D /* WM_GETTEXT */ && message.WParam == 128 && SelectedIndex == 1)
                readClosedText = true;
            if (message.Msg != 0x157 /* CB_GETDROPPEDSTATE */ || fired) return;
            bool closed = Mode == "dropdown-query-closed";
            if (closed ? message.Result != 0 || !readClosedText : message.Result == 0 || exactLookups < 2)
                return;
            fired = true;
            Record("Q");
            switch (Mode)
            {
                case "dropdown-query-dialog": show(); break;
                case "dropdown-query-duplicate": Items[3] = "North"; break;
                case "dropdown-query-index":
                case "dropdown-query-closed": SelectedIndex = 2; break;
            }
        }
    }

    sealed class BackgroundWindow : Form
    {
        protected override bool ShowWithoutActivation => true;
    }

    [System.Runtime.InteropServices.DllImport("user32.dll")]
    static extern IntPtr GetWindow(IntPtr handle, uint command);

    [System.Runtime.InteropServices.DllImport("user32.dll", CharSet = System.Runtime.InteropServices.CharSet.Unicode)]
    static extern bool SetProp(IntPtr handle, string name, IntPtr value);

    [System.Runtime.InteropServices.DllImport("user32.dll")]
    static extern void NotifyWinEvent(uint kind, IntPtr window, int objectId, int child);

    sealed class ExternalOwner(IntPtr handle) : IWin32Window
    {
        public IntPtr Handle => handle;
    }

    sealed class ExitProbeForm : Form
    {
        public Form Embedded { get; private set; }

        public void FlashMarker()
        {
            var marker = Controls[0];
            if (!marker.Visible || marker.Text != "Verified operator") Environment.Exit(1);
            var handle = marker.Handle;
            marker.Text = "Pending edits";
            NotifyWinEvent(0x800C /* EVENT_OBJECT_NAMECHANGE */, handle, -4 /* OBJID_CLIENT */, 0);
            Record("warning");
            marker.Text = "Verified operator";
            if (!marker.Visible || marker.Handle != handle) Environment.Exit(1);
            Record("restored");
        }

        protected override void WndProc(ref Message message)
        {
            if (message.Msg == 0x0010 && (Embedded != null || Mode is "verified-exit-inline" or "verified-exit-content" or "verified-exit-notice" or "verified-exit-marker-flash" or "verified-exit-before-close")) Record("close-sent");
            // Change the same HWND after initial verification, before WM_NULL returns.
            if (message.Msg == 0 && message.WParam == (IntPtr)GracefulClose.ProbeTag)
            {
                if (Mode is "verified-exit-inline" or "verified-exit-content") Record("probed");
                else if (Mode == "verified-exit-marker-flash")
                {
                    FlashMarker();
                }
                else if (Mode == "verified-exit-notice")
                {
                    var notice = new Label { Text = "Unsaved changes", Top = 60, AutoSize = true };
                    Controls.Add(notice);
                    if (!notice.Visible || !notice.IsHandleCreated || !Controls[0].Visible) Environment.Exit(1);
                    Record("notice");
                }
                else if (Mode is "verified-exit-embedded" or "verified-exit-embedded-flash")
                {
                    var marker = Controls[0];
                    Embedded = new Form { TopLevel = false, Text = "Pending edits", Top = 70, Height = 140 };
                    var discard = new Button { Text = "Discard" };
                    discard.Click += (_, _) => Record("discarded");
                    Embedded.Controls.Add(discard);
                    Controls.Add(Embedded);
                    Embedded.Show();
                    if (!Embedded.Visible || !marker.Visible || marker.Text != "Verified operator")
                        Environment.Exit(1);
                    Record("embedded");
                    if (Mode == "verified-exit-embedded-flash")
                    {
                        // No nested window remains for the post-probe UIA scan.
                        Embedded.Hide();
                        Record("hidden");
                    }
                }
                else if (Mode == "verified-exit-cancel-probe")
                {
                    Record("probing");
                    var finish = Environment.GetEnvironmentVariable("QA_BUDDY_FIXTURE_PID") + ".finish";
                    var deadline = Environment.TickCount64 + 5000;
                    while (!File.Exists(finish) && Environment.TickCount64 < deadline) Thread.Sleep(20);
                }
                else
                {
                    if (Mode == "verified-exit-expired") Controls[0].Text = "Session expired";
                    else Name = "Replacement";
                    Record("changed");
                }
            }
            base.WndProc(ref message);
        }
    }

    sealed class RowLabel
    {
        public string Caption = "ridge";
        public override string ToString() => Caption;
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
        if (args is ["--independent", var signalName])
        {
            using var start = EventWaitHandle.OpenExisting(signalName);
            using var ready = EventWaitHandle.OpenExisting(signalName + "-shown");
            using var prompt = new BackgroundWindow { Text = "Pending changes" };
            if (!start.WaitOne(15000)) Environment.Exit(1);
            prompt.Show();
            if (!prompt.Visible || GetWindow(prompt.Handle, 4) != IntPtr.Zero) Environment.Exit(1);
            Record("shown");
            ready.Set();
            var deadline = Environment.TickCount64 + 30000;
            while (!File.Exists(Environment.GetEnvironmentVariable("QA_BUDDY_FIXTURE_PID") + ".finish"))
            {
                if (Environment.TickCount64 >= deadline) Environment.Exit(1);
                Application.DoEvents();
                Thread.Sleep(20);
            }
            if (prompt.Visible) Record("prompt-open");
            return;
        }
        if (args is ["--broker", var ownerHandle, var brokerSignal])
        {
            using var trigger = EventWaitHandle.OpenExisting(brokerSignal);
            using var prompt = new BackgroundWindow { Text = "Pending changes" };
            var owner = new ExternalOwner((IntPtr)long.Parse(ownerHandle));
            if (!trigger.WaitOne(15000)) Environment.Exit(1);
            prompt.Show(owner);
            if (!prompt.Visible || GetWindow(prompt.Handle, 4) != owner.Handle) Environment.Exit(1);
            prompt.Close();
            if (!prompt.IsDisposed) Environment.Exit(1);
            Record("showngone");
            return;
        }
        if (args is ["--flash-background"])
        {
            // Leave the process alive while the emitting thread and HWND disappear.
            bool shown = false;
            var worker = new Thread(() =>
            {
                using var window = new BackgroundWindow { Text = Title };
                window.Show();
                shown = window.Visible;
                // Hide immediately but keep the unrelated HWND attributable
                // while the desktop callback inspects its owner chain.
                window.Hide();
                Thread.Sleep(350);
                window.Close();
            });
            worker.SetApartmentState(ApartmentState.STA);
            worker.Start();
            if (!worker.Join(3000) || !shown) Environment.Exit(1);
            Thread.Sleep(100);
            return;
        }
        if (args is ["--background"])
        {
            using var window = new BackgroundWindow { Text = Title };
            using var timer = new System.Windows.Forms.Timer { Interval = 350 };
            timer.Tick += (_, _) => window.Close();
            window.Shown += (_, _) => timer.Start();
            Application.Run(window);
            return;
        }
        if (args is ["--signin-helper"])
        {
            using var prompt = new BackgroundWindow { Text = "Pending changes" };
            prompt.Show();
            if (!prompt.Visible || GetWindow(prompt.Handle, 4) != IntPtr.Zero) Environment.Exit(1);
            Record("shown");
            // Keep the HWND attributable across multiple event pump cycles.
            var until = Environment.TickCount64 + 500;
            while (Environment.TickCount64 < until)
            {
                Application.DoEvents();
                Thread.Sleep(10);
            }
            prompt.Close();
            if (!prompt.IsDisposed) Environment.Exit(1);
            Record("gone");
            return;
        }
        if (args is ["--child-warning"])
        {
            using var warning = new Form { Text = "Pending changes" };
            warning.Shown += (_, _) =>
            {
                Record("shown");
                warning.Close();
            };
            Application.Run(warning);
            Record("gone");
            return;
        }
        if (Mode == "provider")
        {
            if (args is ["--external-provider", var request])
            {
                var until = Environment.TickCount64 + 10000;
                while (!File.Exists(request))
                {
                    if (Environment.TickCount64 >= until) Environment.Exit(1);
                    Thread.Sleep(20);
                }
            }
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
        using var form = Mode is "verified-exit-expired" or "verified-exit-remapped" or "verified-exit-cancel-probe"
            or "verified-exit-embedded" or "verified-exit-embedded-flash" or "verified-exit-inline"
            or "verified-exit-content" or "verified-exit-notice" or "verified-exit-marker-flash" or "verified-exit-before-close"
            ? new ExitProbeForm() : new Form();
        form.Text = Title;
        form.Name = "Main";
        form.Width = 460;
        form.Height = 420;
        if (Mode == "mixed-task")
        {
            var next = new Button { Name = "NextPage", Text = "Next", Dock = DockStyle.Top };
            var entry = new TextBox { Name = "City", AccessibleName = "City", Dock = DockStyle.Top };
            var hidden = new TextBox { Name = "PrivateInput", UseSystemPasswordChar = true, Dock = DockStyle.Top };
            next.Click += (_, _) => next.Enabled = entry.Text != "Testville";
            form.Controls.AddRange([next, hidden, entry]);
            form.ActiveControl = entry;
            Application.Run(form);
            return;
        }
        if (Mode == "verified-exit-preflight")
        {
            using var warning = new Form { Text = "Synthetic warning" };
            form.FormClosing += (_, e) => { Record("late-close"); e.Cancel = true; };
            form.Shown += async (_, _) =>
            {
                var handle = form.Handle;
                const string property = "Fixture.ExitCookie";
                if (!SetProp(handle, property, (IntPtr)1)) Environment.Exit(1);
                await Task.Run(() =>
                {
                    // Simulate HWND reuse during the last successful scan. Keep
                    // the window responsive so any stale WM_CLOSE is observable.
                    bool replaced = false;
                    if (GracefulClose.Request(handle, Environment.ProcessId, property, (IntPtr)1,
                        System.Diagnostics.Stopwatch.StartNew(), 3000, () =>
                        {
                            replaced = SetProp(handle, property, (IntPtr)2);
                        }) || !replaced) Environment.Exit(1);
                    Record("replacement-refused");
                    bool scanned = false;
                    if (GracefulClose.Request(handle, Environment.ProcessId + 1, property, (IntPtr)2,
                        System.Diagnostics.Stopwatch.StartNew(), 3000, () => scanned = true) || !scanned)
                        Environment.Exit(1);
                    Record("foreign-refused");
                    try
                    {
                        GracefulClose.Request(handle, Environment.ProcessId, property, (IntPtr)2,
                            System.Diagnostics.Stopwatch.StartNew(), 3000, () =>
                        {
                            // A prompt wins the race immediately before dispatch.
                            form.Invoke(new Action(() => warning.Show(form)));
                            throw new InvalidOperationException("prompt detected");
                        });
                        Environment.Exit(1);
                    }
                    catch (InvalidOperationException ex) when (ex.Message == "prompt detected")
                    {
                        Record("refused");
                    }
                });
                // Continue pumping so any outstanding delivery becomes observable.
                await Task.Delay(500);
                if (warning.Visible) Record("prompt-open");
                Environment.Exit(0);
            };
            Application.Run(form);
            return;
        }
        if (Mode == "verified-exit-delayed")
        {
            // Keep the UI thread out of its message pump until the send expires.
            // A posted close would be delivered when the pump resumes.
            form.FormClosing += (_, _) => Record("late-close");
            using var resumed = new System.Windows.Forms.Timer { Interval = 300 };
            resumed.Tick += (_, _) =>
            {
                Record("responsive");
                Environment.Exit(0);
            };
            form.Shown += (_, _) =>
            {
                var handle = form.Handle;
                var delivery = Task.Run(() => GracefulClose.Send(handle, 500));
                var deadline = Environment.TickCount64 + 5000;
                while (!delivery.IsCompleted && Environment.TickCount64 < deadline)
                    Thread.Sleep(10);
                if (!delivery.IsCompletedSuccessfully || delivery.Result) Environment.Exit(1);
                resumed.Start();
            };
            Application.Run(form);
            return;
        }
        if (Mode.StartsWith("verified-exit", StringComparison.Ordinal))
        {
            form.Controls.Add(new Label { Text = "Verified operator", AutoSize = true });
            if (Mode == "verified-exit-masked")
            {
                var label = form.Controls[0];
                label.AccessibleName = label.Text;
                label.Text = "Pending changes";
                form.Shown += (_, _) =>
                {
                    if (!label.Visible || label.AccessibilityObject.Name != "Verified operator") Environment.Exit(1);
                    Record("masked");
                };
            }
            if (Mode is "verified-exit-populated" or "verified-exit-group")
            {
                var heading = new Label { Name = "Heading", Text = "Catalog", Top = 45, AutoSize = true };
                var browse = new Button { Name = "BrowseAction", Text = "Browse", Top = 80 };
                browse.Click += (_, _) => Record("clicked");
                if (Mode == "verified-exit-group")
                {
                    var section = new GroupBox { Name = "Section", Text = "Overview", FlatStyle = FlatStyle.System, Dock = DockStyle.Fill };
                    var marker = form.Controls[0];
                    marker.Top = 20;
                    section.Controls.AddRange([marker, heading, browse]);
                    form.Controls.Add(section);
                }
                else form.Controls.AddRange([heading, browse]);
                form.Shown += (_, _) =>
                {
                    if (!heading.Visible || !browse.Visible || !heading.IsHandleCreated || !browse.IsHandleCreated)
                        Environment.Exit(1);
                    Record("populated");
                };
            }
            if (Mode == "verified-exit-content")
            {
                var readyLabel = new Label { Text = "Ready", Top = 60, AutoSize = true };
                form.Controls.Add(readyLabel);
                readyLabel.BringToFront();
                form.Shown += (_, _) =>
                {
                    if (!readyLabel.Visible || !readyLabel.IsHandleCreated) Environment.Exit(1);
                    Record("content");
                };
            }
            if (Mode == "verified-exit-password")
            {
                var field = new TextBox { Top = 60, UseSystemPasswordChar = true };
                form.Controls.Add(field);
                form.Shown += (_, _) =>
                {
                    if (!field.Visible) Environment.Exit(1);
                    Record("protected");
                };
            }
            // Present before exit monitoring tightens, on the same root as the marker.
            if (Mode == "verified-exit-inline")
            {
                var notice = new Label { Text = "Pending draft", Top = 60, AutoSize = true };
                var draft = new TextBox { Top = 95 };
                var abandon = new Button { Text = "Discard", Top = 135 };
                abandon.Click += (_, _) => Record("discarded");
                form.Controls.AddRange(new Control[] { notice, draft, abandon });
                form.Shown += (_, _) =>
                {
                    if (!form.Controls[0].Visible || !notice.Visible || !draft.Visible || !abandon.Visible)
                        Environment.Exit(1);
                    Record("inline");
                };
            }
            using var warning = new Form { Text = "Unsaved draft" };
            var discard = new Button { Text = "Discard" };
            discard.Click += (_, _) => Record("discarded");
            warning.Controls.Add(discard);
            void FlashWarning()
            {
                warning.Shown += (_, _) =>
                {
                    Record("shown");
                    warning.Close();
                };
                warning.ShowDialog();
                Record("gone");
            }
            // Show and hide an accessible child without creating an HWND.
            void FlashVirtualWarning()
            {
                PaintEventHandler draw = (_, args) => args.Graphics.DrawString(
                    "Draft pending", form.Font, Brushes.Black, 10, 60);
                form.Paint += draw;
                form.Refresh();
                NotifyWinEvent(0x8002, form.Handle, -4 /* OBJID_CLIENT */, 2);
                Record("shown");
                form.Paint -= draw;
                form.Refresh();
                NotifyWinEvent(0x8003, form.Handle, -4, 2);
                Record("gone");
            }
            void FlashOnWorker()
            {
                bool shown = false;
                var worker = new Thread(() =>
                {
                    using var prompt = new Form { Text = "Pending changes" };
                    prompt.Show();
                    shown = prompt.Visible;
                    prompt.Close();
                });
                worker.SetApartmentState(ApartmentState.STA);
                worker.Start();
                if (!worker.Join(5000) || !shown) Environment.Exit(1);
                Record("showngone");
            }
            if (Mode == "verified-exit-launch-thread") FlashOnWorker();
            if (Mode == "verified-exit-launch-warning") FlashWarning();
            var signal = @"Local\Fixture-" + Guid.NewGuid().ToString("N");
            bool independent = Mode == "verified-exit-independent";
            using var shownSignal = independent
                ? new EventWaitHandle(false, EventResetMode.ManualReset, signal + "-shown") : null;
            using var trigger = independent || Mode == "verified-exit-broker"
                ? new EventWaitHandle(false, EventResetMode.ManualReset, signal) : null;
            using var broker = trigger == null ? null : System.Diagnostics.Process.Start(
                new System.Diagnostics.ProcessStartInfo(Environment.ProcessPath!,
                    independent ? $"--independent {signal}" : $"--broker {form.Handle.ToInt64()} {signal}") { UseShellExecute = false });
            using var signIn = new System.Windows.Forms.Timer { Interval = 700 };
            if (Mode == "verified-exit-signin-direct")
            {
                var label = form.Controls[0];
                label.Text = "Pending edits";
                form.Shown += (_, _) => signIn.Start();
                signIn.Tick += (_, _) =>
                {
                    signIn.Stop();
                    if (!label.Visible || label.Text != "Pending edits") Environment.Exit(1);
                    var handle = label.Handle;
                    Record("warning");
                    label.Text = "Verified operator";
                    NotifyWinEvent(0x800C /* EVENT_OBJECT_NAMECHANGE */, handle, -4, 0);
                    if (!label.Visible || label.Handle != handle) Environment.Exit(1);
                    Record("matched");
                    form.Activate();
                };
            }
            if (Mode == "verified-exit-handoff")
            {
                form.Controls[0].Text = "Signing in";
                form.Shown += async (_, _) =>
                {
                    await Task.Delay(700);
                    form.Hide();
                    // The harness owns this unrelated provider outside the protected job.
                    File.WriteAllText(pidFile + ".provider", "ready");
                    while (!File.Exists(pidFile + ".returned")) await Task.Delay(20);
                    form.Controls[0].Text = "Verified operator";
                    form.Show();
                    form.Activate();
                };
            }
            if (Mode is "verified-exit-signin-warning" or "verified-exit-signin-helper" or "verified-exit-signin-inline"
                or "verified-exit-signin-virtual" or "verified-exit-signin-rename")
            {
                form.Controls[0].Text = "Signing in";
                signIn.Tick += async (_, _) =>
                {
                    signIn.Stop();
                    if (Mode == "verified-exit-signin-helper")
                    {
                        using var helper = System.Diagnostics.Process.Start(
                            new System.Diagnostics.ProcessStartInfo(Environment.ProcessPath!, "--signin-helper")
                            { UseShellExecute = false });
                        if (helper == null || !helper.WaitForExit(5000) || helper.ExitCode != 0)
                            Environment.Exit(1);
                    }
                    else if (Mode == "verified-exit-signin-virtual")
                    {
                        FlashVirtualWarning();
                        // Keep the marker unavailable while the hook drains.
                        await Task.Delay(500);
                    }
                    else if (Mode == "verified-exit-signin-rename")
                    {
                        var label = form.Controls[0];
                        var handle = label.Handle;
                        label.Text = "Pending edits";
                        label.Refresh();
                        if (!label.Visible || label.Handle != handle) Environment.Exit(1);
                        NotifyWinEvent(0x800C, handle, -4, 0);
                        Record("warning");
                        label.Text = "Signing in";
                        NotifyWinEvent(0x800C, handle, -4, 0);
                        if (!label.Visible || label.Handle != handle) Environment.Exit(1);
                        Record("restored");
                        // Deliver both events before the marker can match.
                        await Task.Delay(500);
                    }
                    else if (Mode == "verified-exit-signin-inline")
                    {
                        // Keep the HWND alive and ordinary even after hiding it.
                        var notice = new Label { Text = "Pending edits", Top = 65, AutoSize = true };
                        form.Controls.Add(notice);
                        notice.Refresh();
                        if (!notice.Visible || !notice.IsHandleCreated) Environment.Exit(1);
                        Record("shown");
                        notice.Hide();
                        if (notice.Visible || !notice.IsHandleCreated) Environment.Exit(1);
                        Record("gone");
                    }
                    else FlashWarning();
                    form.Controls[0].Text = "Verified operator";
                    form.Activate();
                };
                form.Shown += (_, _) => signIn.Start();
            }
            form.FormClosing += (_, e) =>
            {
                Record("graceful");
                if (independent)
                {
                    trigger!.Set();
                    if (!shownSignal!.WaitOne(5000)) Environment.Exit(1);
                    return;
                }
                if (Mode == "verified-exit-broker")
                {
                    trigger.Set();
                    // Cross-process ownership can send synchronous messages.
                    var deadline = Environment.TickCount64 + 5000;
                    while (!broker.WaitForExit(10) && Environment.TickCount64 < deadline)
                        Application.DoEvents();
                    if (!broker.HasExited || broker.ExitCode != 0) Environment.Exit(1);
                    return;
                }
                if (Mode == "verified-exit-child")
                {
                    using var child = System.Diagnostics.Process.Start(
                        new System.Diagnostics.ProcessStartInfo(Environment.ProcessPath!, "--child-warning")
                        { UseShellExecute = false });
                    if (child == null || !child.WaitForExit(5000) || child.ExitCode != 0)
                        Environment.Exit(1);
                    return;
                }
                if (Mode == "verified-exit-virtual")
                {
                    FlashVirtualWarning();
                    return;
                }
                if (Mode == "verified-exit-changed")
                {
                    e.Cancel = true;
                    form.Controls[0].Text = "Draft pending";
                    form.Refresh();
                    Record("changed");
                    return;
                }
                if (Mode == "verified-exit-thread")
                {
                    // Destroy both the HWND and its thread before returning
                    // from WM_CLOSE. The main window still exits cleanly.
                    FlashOnWorker();
                    return;
                }
                if (Mode == "verified-exit-transient")
                {
                    // The fixture itself dismisses the dialog inside WM_CLOSE.
                    warning.Shown += (_, _) =>
                    {
                        Record("shown");
                        warning.Close();
                    };
                    warning.ShowDialog(form);
                    if (!warning.Visible) Record("gone");
                    return;
                }
                if (Mode == "verified-exit-slow")
                {
                    Thread.Sleep(900);
                    return;
                }
                if (Mode is "verified-exit" or "verified-exit-handoff" or "verified-exit-populated" or "verified-exit-group") return;
                e.Cancel = true;
                if (Mode == "verified-exit-prompt") warning.ShowDialog(form);
            };
            // The test signals the fixture only after helper shutdown. A modal
            // message loop also services this timer, without answering the prompt.
            using var finish = new System.Windows.Forms.Timer { Interval = 100 };
            var expires = Environment.TickCount64 + 60000;
            bool flashed = false;
            finish.Tick += (_, _) =>
            {
                if (!flashed && Mode == "verified-exit-before-close" && File.Exists(pidFile + ".flash"))
                {
                    flashed = true;
                    ((ExitProbeForm)form).FlashMarker();
                }
                if (File.Exists(pidFile + ".finish"))
                {
                    Record((Mode == "verified-exit-masked" && form.Controls[0].Visible && form.Controls[0].Text == "Pending changes") ||
                        (Mode == "verified-exit-changed" && form.Controls[0].Visible && form.Controls[0].Text == "Draft pending") ||
                        ((Mode is "verified-exit-inline" or "verified-exit-content" or "verified-exit-notice") && form.Visible && form.Controls.Cast<Control>().All(c => c.Visible)) ||
                        warning.Visible || form is ExitProbeForm { Embedded.Visible: true } ? "prompt-open" : "still-open");
                    Environment.Exit(0);
                }
                if (Environment.TickCount64 >= expires) Environment.Exit(1);
            };
            finish.Start();
            form.Shown += (_, _) => form.Activate();
            Application.Run(form);
            return;
        }
        if (Mode is "forms-state" or "dropdown" or "dropdown-focus" or "dropdown-dialog" or "dropdown-close-dialog" ||
            Mode.StartsWith("dropdown-query-", StringComparison.Ordinal))
        {
            using var extraWindow = new BackgroundWindow();
            var list = Mode.StartsWith("dropdown-query-", StringComparison.Ordinal)
                ? new QueryComboBox(() => extraWindow.Show(form)) : new ComboBox();
            list.Name = "Region";
            list.DropDownStyle = ComboBoxStyle.DropDownList;
            list.Dock = DockStyle.Top;
            list.Items.AddRange(["Northwest", "North", "East", "East", "West", "west"]);
            list.SelectedIndex = 0;
            var check = new BinaryCheckBox { FlatStyle = FlatStyle.System, Name = "Archive", Text = "Archive", Dock = DockStyle.Top };
            list.SelectedIndexChanged += (_, _) => Record("L");
            check.CheckedChanged += (_, _) => Record("C");
            if (Mode != "forms-state")
            {
                if (Mode == "dropdown-focus") list.DropDown += (_, _) => check.Focus();
                if (Mode == "dropdown-dialog") list.DropDown += (_, _) => extraWindow.Show(form);
                if (Mode == "dropdown-close-dialog") list.DropDownClosed += (_, _) => extraWindow.Show(form);
                form.Controls.AddRange([list, check]);
                form.ActiveControl = list;
                Application.Run(form);
                return;
            }
            var radio = new RadioButton { Name = "Local", Text = "Local", Dock = DockStyle.Top, TabStop = false };
            var finish = new Button { Name = "Finish", Text = "Complete", Dock = DockStyle.Top, TabIndex = 0 };
            var revert = new CheckBox { Name = "Revert", Text = "Revert", Dock = DockStyle.Top };
            revert.CheckedChanged += (_, _) =>
            {
                if (!revert.Checked) return;
                Record("V");
                revert.Checked = false;
            };
            var tri = new CheckBox { Name = "Cycle", ThreeState = true, Checked = true, Dock = DockStyle.Top };
            tri.CheckStateChanged += (_, _) => Record("T");
            var changing = new ComboBox { Name = "Changing", DropDownStyle = ComboBoxStyle.DropDownList, Dock = DockStyle.Top };
            changing.Items.AddRange(["Start", "Middle", "End"]);
            changing.SelectedIndex = 0;
            changing.SelectedIndexChanged += (_, _) =>
            {
                if (changing.SelectedIndex != 1 || changing.Items[2] as string == "Middle") return;
                changing.Items[2] = "Middle";
                Record("D");
            };
            var alias = new ComboBox { Name = "Alias", DropDownStyle = ComboBoxStyle.DropDownList, Dock = DockStyle.Top };
            var row = new RowLabel();
            alias.Items.AddRange(["Plain", row, "Valley"]);
            alias.SelectedIndex = 0;
            // WinForms accessibility reads the managed item. Change its
            // description after the native list has copied the original.
            form.Load += (_, _) => row.Caption = "Ridge";
            alias.SelectedIndexChanged += (_, _) => Record("A");
            var closing = new ComboBox { Name = "Closing", DropDownStyle = ComboBoxStyle.DropDownList, Dock = DockStyle.Top };
            var other = new RowLabel { Caption = "Meadow" };
            closing.Items.AddRange(["Forest", "River", other]);
            closing.SelectedIndex = 0;
            closing.DropDownClosed += (_, _) =>
            {
                if (closing.SelectedIndex != 1 || other.Caption != "Meadow") return;
                // Only the managed label changes. The native list still has
                // one River and the selected row and caption stay unchanged.
                other.Caption = "River";
                Record("M");
            };
            form.Controls.AddRange([finish, radio, check, list, revert, tri, changing, alias, closing]);
            form.ActiveControl = finish;
            radio.CheckedChanged += (_, _) => Record("R");
            Application.Run(form);
            return;
        }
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
