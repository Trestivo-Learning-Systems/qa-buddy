using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text;
using Microsoft.Win32.SafeHandles;

// Keep the original process handle. Never reopen a process by PID for cleanup.
sealed class OwnedDesktop : IDisposable
{
    private readonly Process process;
    private readonly SafeFileHandle job;
    private readonly long started;
    private readonly int session = Process.GetCurrentProcess().SessionId;
    private readonly string property = "QABuddy." + Guid.NewGuid().ToString("N");
    private int sequence;
    public int Pid => process.Id;
    public int Count { get; private set; }
    public record struct Candidate(IntPtr Handle, IntPtr Cookie);

    public OwnedDesktop(string path)
    {
        CheckDesktop();
        job = CreateJobObject(IntPtr.Zero, null);
        var limits = new ExtendedLimits();
        // Terminate only this disposable client on helper exit, never its children.
        limits.Basic.Flags = 0x2000 | 0x1000; // KILL_ON_JOB_CLOSE | SILENT_BREAKAWAY_OK
        if (job.IsInvalid || !SetInformationJobObject(job, 9, ref limits, Marshal.SizeOf<ExtendedLimits>()))
            throw new Refusal("Could not establish the cleanup job.");
        var start = new ProcessStartInfo(path)
        {
            WorkingDirectory = Path.GetDirectoryName(path)!,
            UseShellExecute = false, RedirectStandardInput = true,
            RedirectStandardOutput = true, RedirectStandardError = true
        };
        process = Process.Start(start) ?? throw new Refusal("Could not start the approved application.");
        try
        {
            if (!AssignProcessToJobObject(job, process.Handle))
                throw new Refusal("Cannot guarantee cleanup of the launched process.");
            // Client diagnostics cannot inherit or fill the agent's protocol pipes.
            process.StandardInput.Close();
            _ = process.StandardOutput.BaseStream.CopyToAsync(Stream.Null);
            _ = process.StandardError.BaseStream.CopyToAsync(Stream.Null);
            started = process.StartTime.ToUniversalTime().Ticks;
            if (!string.Equals(process.MainModule?.FileName, path, StringComparison.OrdinalIgnoreCase))
                throw new Refusal("Executable mismatch. Process handoff is unsupported.");
            CheckProcess();
        }
        catch
        {
            Dispose();
            throw;
        }
    }

    public static void CheckDesktop()
    {
        if (!Environment.UserInteractive || !WTSQuerySessionInformation(IntPtr.Zero, -1, 8, out var buffer, out var bytes))
            throw new Refusal("Cannot verify the interactive session.");
        try
        {
            if (bytes < 4 || Marshal.ReadInt32(buffer) != 0)
                throw new Refusal("Reconnect the active desktop and take a fresh snapshot.");
        }
        finally { WTSFreeMemory(buffer); }
        var desktop = OpenInputDesktop(0, false, 1);
        try
        {
            var name = new StringBuilder(256);
            if (desktop == IntPtr.Zero || !GetUserObjectInformation(desktop, 2, name, 512, out _) ||
                !string.Equals(name.ToString(), "Default", StringComparison.OrdinalIgnoreCase))
                throw new Refusal("Unlock the interactive desktop and take a fresh snapshot.");
        }
        finally { if (desktop != IntPtr.Zero) CloseDesktop(desktop); }
    }

    private void CheckProcess()
    {
        CheckDesktop();
        if (process.HasExited || process.SessionId != session || process.StartTime.ToUniversalTime().Ticks != started)
            throw new Refusal("The launched process ended or changed. Child process handoff is unsupported.");
    }

    private bool Eligible(IntPtr handle)
    {
        GetWindowThreadProcessId(handle, out var pid);
        return pid == Pid && IsWindowVisible(handle) && IsWindowEnabled(handle) && !IsIconic(handle)
            && GetClientRect(handle, out var rect) && rect.Right > 0 && rect.Bottom > 0;
    }

    public Candidate[] Candidates()
    {
        CheckProcess();
        var found = new List<Candidate>();
        bool unidentified = false;
        // No titles or UIA data from other windows. A modal's disabled owner is ineligible.
        bool enumerated = EnumWindows((handle, _) =>
        {
            if (!Eligible(handle)) return true;
            // Skip transient tooltip / menu popups that cannot be activated.
            if ((GetWindowLong(handle, -20) & 0x08000000) != 0) return true;
            var cookie = GetProp(handle, property);
            if (cookie == IntPtr.Zero)
            {
                cookie = new IntPtr(++sequence);
                if (!SetProp(handle, property, cookie)) { unidentified = true; return false; }
            }
            found.Add(new Candidate(handle, cookie));
            return true;
        }, IntPtr.Zero);
        if (!enumerated || unidentified) throw new Refusal("Could not verify all eligible windows.");
        Count = found.Count;
        CheckProcess();
        return found.OrderBy(c => c.Cookie.ToInt64()).ToArray();
    }

    public static bool Active(Candidate candidate) =>
        candidate.Handle != IntPtr.Zero && GetForegroundWindow() == candidate.Handle;

    // Only request focus on the sole replacement of a window we just activated.
    // Windows may decline. Do not synthesize input or relax the foreground check.
    public void RequestFocus(Candidate candidate)
    {
        var current = Candidates();
        if (current.Length == 1 && current[0] == candidate && !Active(candidate))
            SetForegroundWindow(candidate.Handle);
    }

    private void VerifyFormsControl(Candidate owner, IntPtr handle, string kind)
    {
        Verify(owner);
        var name = new StringBuilder(256);
        if (handle == IntPtr.Zero || GetWindowThreadProcessId(handle, out var pid) == 0 ||
            pid != Pid || !IsChild(owner.Handle, handle) || !IsWindowVisible(handle) ||
            !IsWindowEnabled(handle) || GetClassName(handle, name, name.Capacity) == 0 ||
            !name.ToString().StartsWith("WindowsForms10." + kind + ".", StringComparison.OrdinalIgnoreCase))
            throw new Refusal("Cannot verify an owned, visible Windows Forms control.");
    }

    public void VerifyStateControl(Candidate owner, IntPtr handle, bool combo)
    {
        VerifyFormsControl(owner, handle, combo ? "COMBOBOX" : "BUTTON");
        // Custom renderers need not display the accessible item text.
        if (combo && (GetWindowLong(handle, -16) & 0x33) != 3)
            throw new Refusal("Use a standard non-editable Windows Forms dropdown.");
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct ComboBoxInfo
    {
        public int Size;
        public Rect Item, Button;
        public uint ButtonState;
        public IntPtr Combo, Edit, List;
    }

    [DllImport("user32.dll")]
    private static extern bool GetComboBoxInfo(IntPtr handle, ref ComboBoxInfo info);

    public IntPtr ComboList(Candidate owner, IntPtr handle)
    {
        VerifyStateControl(owner, handle, true);
        var info = new ComboBoxInfo { Size = Marshal.SizeOf<ComboBoxInfo>() };
        if (!GetComboBoxInfo(handle, ref info) || info.Combo != handle || info.List == 0 ||
            GetWindowThreadProcessId(info.List, out var pid) == 0 || pid != Pid)
            throw new Refusal("Cannot verify dropdown list ownership.");
        return info.List;
    }

    public void VerifyTwoStateCheck(Candidate owner, IntPtr handle)
    {
        VerifyStateControl(owner, handle, false);
        // UIA ToggleState.On does not tell us whether the next state is
        // indeterminate. Owner-drawn and BS_3STATE controls are ambiguous.
        if ((GetWindowLong(handle, -16) & 0xF) is not (2 or 3)) // BS_CHECKBOX, BS_AUTOCHECKBOX
            throw new Refusal("Cannot verify a two-state checkbox before clearing it.");
    }

    [DllImport("user32.dll", EntryPoint = "SendMessageTimeoutW", ExactSpelling = true, CharSet = CharSet.Unicode)]
    private static extern IntPtr FindComboItem(IntPtr handle, uint message, nint start,
        string text, uint flags, uint timeout, out nuint index);

    public void VerifyUniqueItem(Candidate owner, IntPtr handle, int index, string expected)
    {
        VerifyStateControl(owner, handle, true);
        // CB_FINDSTRINGEXACT starts AFTER the supplied row and wraps. Only
        // a unique match returns to that row. Refuse case aliases as well.
        if (FindComboItem(handle, 0x158, index, expected, 3, 800, out var found) == 0 ||
            found != (nuint)index)
            throw new Refusal("Cannot confirm a unique dropdown item.");

        // The lookup ignores case and UIA can expose an alias. Read the
        // indexed native string both before selection and after collapse.
        if (SendMessageTimeout(handle, 0x149 /* CB_GETLBTEXTLEN */, index, 0, 3, 800, out var size) == 0 ||
            size != (nuint)expected.Length)
            throw new Refusal("Cannot confirm exact native dropdown item.");
        VerifyStateControl(owner, handle, true);
        var label = new StringBuilder(65536);
        if (ReadCaption(handle, 0x148 /* CB_GETLBTEXT */, index, label, 3, 800, out var copied) == 0 ||
            copied != size || !string.Equals(label.ToString(), expected, StringComparison.Ordinal))
            throw new Refusal("Cannot confirm exact native dropdown item.");
    }

    public bool ComboText(Candidate owner, IntPtr handle, string expected)
    {
        VerifyStateControl(owner, handle, true);
        var text = new StringBuilder(128);
        return ReadCaption(handle, 0x000D /* WM_GETTEXT */, text.Capacity, text, 3, 800, out var length) != 0 &&
            length == (nuint)expected.Length && text.ToString() == expected;
    }

    public (int Count, int Index) ComboState(Candidate owner, IntPtr handle)
    {
        VerifyStateControl(owner, handle, true);
        if (SendMessageTimeout(handle, 0x146 /* CB_GETCOUNT */, 0, 0, 3, 800, out var count) == 0 ||
            count == 0 || count > 512 ||
            SendMessageTimeout(handle, 0x147 /* CB_GETCURSEL */, 0, 0, 3, 800, out var index) == 0)
            throw new Refusal("Cannot verify dropdown contents.");
        var selected = unchecked((int)index);
        if (selected < -1 || selected >= (int)count) throw new Refusal("Invalid dropdown selection.");
        return ((int)count, selected);
    }

    // TCM_GETITEMW is above WM_USER. Windows does not marshal its pointers.
    // Use only a fixed, non-executable scratch buffer in the launched client.
    // Never follow pointers returned by the control or reopen a process by PID.
    private bool tabReadPending;
    public bool TabCaption(Candidate owner, IntPtr handle, int index, int count, string expected)
    {
        void VerifySelection()
        {
            VerifyFormsControl(owner, handle, "SysTabControl32");
            const int OwnerDrawFixed = 0x2000;
            var style = GetWindowLong(handle, -16);
            if (style == 0 || (style & OwnerDrawFixed) != 0)
                throw new Refusal("Cannot verify native tab header rendering.");
            if (index < 0 || index >= count ||
                SendMessageTimeout(handle, 0x1304 /* TCM_GETITEMCOUNT */, 0, 0, 3, 800, out var items) == 0 ||
                items != (nuint)count ||
                SendMessageTimeout(handle, 0x130B /* TCM_GETCURSEL */, 0, 0, 3, 800, out var current) == 0 ||
                current != (nuint)index)
                throw new Refusal("Cannot verify native tab selection and rendering.");
        }

        VerifySelection();
        var client = process.Handle;
        int pointerSize;
        try
        {
            if (tabReadPending || !IsWow64Process2(client, out var machine, out var native))
                throw new Refusal("Cannot verify the tab caption reader.");
            pointerSize = TabItemLayout.PointerSize(machine, native, IntPtr.Size);
        }
        catch (EntryPointNotFoundException)
        {
            throw new Refusal("Cannot query the tab control architecture.");
        }
        if (pointerSize == 0)
            throw new Refusal("Unsupported tab control architecture.");
        const int capacity = 512, textOffset = 40;
        var buffer = new byte[textOffset + capacity * 2];
        var remote = VirtualAllocEx(client, 0, (nuint)buffer.Length, 0x3000, 0x04);
        if (remote == 0) throw new Refusal("Cannot prepare the tab caption reader.");
        try
        {
            TabItemLayout.WriteHeader(buffer, pointerSize, (nuint)(remote + textOffset), capacity);
            Array.Fill(buffer, (byte)0xff, textOffset, capacity * 2);
            var size = (nuint)buffer.Length;
            if (!WriteProcessMemory(client, remote, buffer, size, out var written) || written != size)
                throw new Refusal("Cannot prepare the tab caption request.");
            VerifySelection();
            tabReadPending = true;
            if (SendMessageTimeout(handle, 0x133C /* TCM_GETITEMW */, index, remote, 3, 800, out var ok) == 0)
                throw new Refusal("Tab caption request did not complete.");
            tabReadPending = false;
            if (ok == 0 || !ReadProcessMemory(client, remote, buffer, size, out var read) || read != size)
                throw new Refusal("Cannot read the tab caption.");
            VerifySelection();
            var caption = Encoding.Unicode.GetString(buffer, textOffset, capacity * 2);
            var end = caption.IndexOf('\0');
            if (end <= 0 || end >= capacity - 1 || string.IsNullOrWhiteSpace(caption[..end]))
                throw new Refusal("Cannot verify the complete tab caption.");
            return caption[..end] == expected;
        }
        finally
        {
            // A timed-out receiver can still be using the buffer. Leave it to job
            // cleanup and block further allocations for this client in that case.
            if (!tabReadPending && !VirtualFreeEx(client, remote, 0, 0x8000))
                throw new Refusal("Cannot release the tab caption buffer.");
        }
    }

    [DllImport("kernel32.dll", ExactSpelling = true)]
    private static extern bool IsWow64Process2(nint process, out ushort processMachine, out ushort nativeMachine);
    [DllImport("kernel32.dll")] private static extern nint VirtualAllocEx(nint process, nint address, nuint size, uint type, uint protection);
    [DllImport("kernel32.dll")] private static extern bool VirtualFreeEx(nint process, nint address, nuint size, uint type);
    [DllImport("kernel32.dll")] private static extern bool WriteProcessMemory(nint process, nint address, byte[] data, nuint size, out nuint written);
    [DllImport("kernel32.dll")] private static extern bool ReadProcessMemory(nint process, nint address, [Out] byte[] data, nuint size, out nuint read);

    // WM_GETTEXT is marshalled by Windows. A full buffer may be truncated.
    public bool ButtonCaption(Candidate owner, IntPtr handle, string expected)
    {
        void VerifyRendering()
        {
            VerifyFormsControl(owner, handle, "BUTTON");
            // Only BS_PUSHBUTTON and BS_DEFPUSHBUTTON with BS_TEXT use the
            // native text renderer. BS_OWNERDRAW can paint unrelated content.
            const int TypeMask = 0x000F, Icon = 0x0040, Bitmap = 0x0080;
            var style = GetWindowLong(handle, -16);
            if (style == 0 || (style & TypeMask) > 1 || (style & (Icon | Bitmap)) != 0)
                throw new Refusal("Cannot verify native button caption rendering.");
        }

        VerifyRendering();
        var caption = new StringBuilder(512);
        if (ReadCaption(handle, 0x000D, caption.Capacity, caption, 3, 800, out var length) == IntPtr.Zero ||
            length == 0 || length >= (nuint)(caption.Capacity - 1) || length != (nuint)caption.Length)
            throw new Refusal("Cannot read the complete button caption.");
        VerifyRendering();
        return caption.ToString() == expected;
    }

    [DllImport("user32.dll", EntryPoint = "SendMessageTimeoutW", ExactSpelling = true, CharSet = CharSet.Unicode)]
    private static extern IntPtr ReadCaption(IntPtr handle, uint message, nint size,
        [Out] StringBuilder text, uint flags, uint timeout, out nuint length);

    // A WinForms Invoke provider can block until ShowDialog returns. Bound
    // the synchronous call on real button HWNDs. Never replay a sent click.
    public bool TryInvokeButton(Candidate owner, IntPtr button)
    {
        if (button == IntPtr.Zero) return false;
        var name = new StringBuilder(256);
        if (GetClassName(button, name, name.Capacity) == 0 ||
            !name.ToString().StartsWith("WindowsForms10.BUTTON.", StringComparison.OrdinalIgnoreCase))
            return false;
        Verify(owner);
        GetWindowThreadProcessId(button, out var pid);
        if (pid != Pid || !IsChild(owner.Handle, button) || !IsWindowEnabled(button) || !IsWindowVisible(button))
            throw new Refusal("Button ownership or state changed. Take a fresh snapshot.");
        const uint BM_CLICK = 0x00F5;
        const uint SMTO_BLOCK = 1, SMTO_ABORTIFHUNG = 2;
        if (SendMessageTimeout(button, BM_CLICK, IntPtr.Zero, IntPtr.Zero,
            SMTO_BLOCK | SMTO_ABORTIFHUNG, 800, out _) != IntPtr.Zero) return true;

        // A blocking dialog disables its owner. A timeout alone proves nothing.
        var next = Candidates();
        if (next.Length == 1 && next[0] != owner && Active(next[0]) &&
            GetProp(owner.Handle, property) == owner.Cookie && !IsWindowEnabled(owner.Handle) && GetWindow(next[0].Handle, 4 /* GW_OWNER */) == owner.Handle)
            return true;
        throw new UnknownActivation();
    }

    public void Verify(Candidate candidate)
    {
        CheckProcess();
        if (!Active(candidate) || !Eligible(candidate.Handle) || GetProp(candidate.Handle, property) != candidate.Cookie)
            throw new WindowChanged();
    }

    public void VerifyTarget(Candidate owner, Candidate[]? group = null)
    {
        var windows = Candidates();
        if (group is { Length: > 1 }
            ? !windows.SequenceEqual(group) || !group.Contains(owner)
            : windows.Length != 1 || windows[0] != owner)
            throw new WindowSetChanged();
        Verify(owner);
    }

    // Only follow an actual GW_OWNER link back to a previously verified
    // window. A supervised modeless destination must be its direct child.
    // A sole modal may have one disabled intermediate owner on the same UI thread.
    public Candidate? VerifyOwner(Candidate owner, Candidate child, Candidate[] group)
    {
        VerifyTarget(child, group);
        bool modal = group.Length == 0;
        if (!modal && (group.Length != 2 || !group.Contains(owner)))
            throw new OwnerFailure("ownerSet");
        var thread = GetWindowThreadProcessId(child.Handle, out var childPid);
        if (thread == 0 || childPid != Pid) throw new OwnerFailure("ownerProcess");
        string? VerifyLink(IntPtr handle, bool intermediate)
        {
            uint ownerThread = GetWindowThreadProcessId(handle, out var pid);
            if (ownerThread == 0 || pid != Pid) throw new OwnerFailure("ownerProcess");
            if (ownerThread != thread) throw new OwnerFailure("ownerThread");
            var visibility = IdentityCheck.VisibilityFailure(intermediate, IsWindowVisible(handle), IsIconic(handle));
            if (visibility == null && IsWindowEnabled(handle) == modal) throw new OwnerFailure("ownerState");
            return visibility;
        }

        if (owner == child || GetProp(owner.Handle, property) != owner.Cookie)
            throw new OwnerFailure("ownerChanged");
        var rootVisibility = VerifyLink(owner.Handle, intermediate: false);
        if (rootVisibility != null) throw new OwnerFailure(rootVisibility);
        var parent = GetWindow(child.Handle, 4 /* GW_OWNER */);
        var failure = IdentityCheck.LinkFailure(parent, owner.Handle);
        if (failure == null) return null;
        if (!modal || parent == IntPtr.Zero || parent == child.Handle)
            throw new OwnerFailure(failure);
        var visibility = VerifyLink(parent, intermediate: true);
        var (linked, blocked) = IdentityCheck.IntermediateOwner(
            GetWindow(parent, 4 /* GW_OWNER */), owner.Handle, visibility);
        if (!linked) throw new OwnerFailure(blocked!);
        // A short-lived intermediate form may already have been disabled
        // before the first enumeration. Bind it before reading its tree.
        var cookie = GetProp(parent, property);
        if (cookie == IntPtr.Zero)
        {
            cookie = new IntPtr(++sequence);
            if (!SetProp(parent, property, cookie)) throw new OwnerFailure("ownerChanged");
        }
        var via = new Candidate(parent, cookie);
        // A hidden bridge still fails authorization. The exact foreground
        // destination may be observed locally only on a proven owner chain.
        if (blocked != null) throw new OwnerFailure(blocked) { BlockedPath = (child, via) };
        return via;
    }

    public bool UppercaseEdit(Candidate owner, IntPtr handle)
    {
        Verify(owner);
        GetWindowThreadProcessId(handle, out var pid);
        const int Uppercase = 0x08, Lowercase = 0x10, Password = 0x20;
        return pid == Pid && IsChild(owner.Handle, handle) &&
            (GetWindowLong(handle, -16) & (Uppercase | Lowercase | Password)) == Uppercase;
    }

    // Address the verified WinForms control's message queue, never the global
    // keyboard. WinForms processes command keys before dispatching a message.
    private IntPtr FocusedTarget(Candidate owner, Candidate[] group)
    {
        VerifyTarget(owner, group);
        var info = new GuiThreadInfo { Size = Marshal.SizeOf<GuiThreadInfo>() };
        uint thread = GetWindowThreadProcessId(owner.Handle, out var pid);
        if (thread == 0 || pid != Pid || !GetGUIThreadInfo(thread, ref info) ||
            info.Active != owner.Handle || info.Focus == IntPtr.Zero || info.MenuOwner != IntPtr.Zero ||
            info.Capture != IntPtr.Zero || (info.Focus != owner.Handle && !IsChild(owner.Handle, info.Focus)) ||
            GetWindowThreadProcessId(info.Focus, out pid) != thread || pid != Pid ||
            !IsWindowEnabled(info.Focus) || !IsWindowVisible(info.Focus))
            throw new Refusal("Focus an enabled control in the approved window first.");
        Verify(owner);
        return info.Focus;
    }

    public IntPtr NavigationFocus(Candidate owner)
    {
        VerifyTarget(owner);
        if (GetWindow(owner.Handle, 4 /* GW_OWNER */) != IntPtr.Zero)
            throw new Refusal("Close the dialog before using a navigation shortcut.");
        return FocusedTarget(owner, []);
    }

    public void Shortcut(Candidate owner, int number, Candidate[] group, IntPtr? expectedFocus = null)
    {
        if (number is < 1 or > 12) throw new Refusal("Use a single function key F1 through F12.");
        foreach (var key in new[] { 0x10, 0x11, 0x12, 0x5B, 0x5C })
            if (GetAsyncKeyState(key) < 0) throw new Refusal("Release modifier keys before the shortcut.");
        var target = FocusedTarget(owner, group);
        if (expectedFocus != null && (target != expectedFocus || NavigationFocus(owner) != target))
            throw new Refusal("Focus changed before navigation. No key sent.");
        int vk = 0x70 + number - 1;
        int bits = 1 | ((int)MapVirtualKey((uint)vk, 0) << 16);
        if (!PostMessage(target, 0x100, vk, bits)) throw new Refusal("Could not queue the function key.");
        if (FocusedTarget(owner, group) != target || !PostMessage(target, 0x101, vk, bits | unchecked((int)0xC0000000)))
            throw new UnknownActivation();
    }

    // Some legacy edits keep placeholder state until a click. Only opt-in
    // activate-fill can send this pair to an unobscured WinForms edit HWND.
    public void ActivateEdit(Candidate owner, IntPtr target, Candidate[] group)
    {
        var name = new StringBuilder(256);
        if (target == IntPtr.Zero || GetClassName(target, name, name.Capacity) == 0 ||
            !name.ToString().StartsWith("WindowsForms10.EDIT.", StringComparison.OrdinalIgnoreCase) ||
            !GetClientRect(target, out var rect) || rect.Right is <= 0 or > 32767 || rect.Bottom is <= 0 or > 32767)
            throw new Refusal("Activate-fill requires an accessible WinForms edit.");
        var point = new Point(rect.Right / 2, rect.Bottom / 2);
        int coords = (point.Y << 16) | point.X;
        if (!ClientToScreen(target, ref point)) throw new Refusal("Cannot locate the approved edit.");
        foreach (uint message in new uint[] { 0x201, 0x202 })
        {
            VerifyTarget(owner, group);
            GetWindowThreadProcessId(target, out var pid);
            if (pid != Pid || !IsChild(owner.Handle, target) || !IsWindowEnabled(target) ||
                !IsWindowVisible(target) || WindowFromPoint(point) != target || (GetWindowLong(target, -16) & 0x20) != 0)
                throw new Refusal("Edit ownership, visibility or password state changed. Inspect before retrying.");
            if (SendMessageTimeout(target, message, message == 0x201 ? 1 : 0, coords, 3, 800, out _) == IntPtr.Zero)
                throw new UnknownActivation();
        }
        if (FocusedTarget(owner, group) != target) throw new Refusal("Edit did not receive focus. Nothing filled.");
    }

    public void Print(Candidate candidate, string path)
    {
        Verify(candidate);
        if (!GetWindowRect(candidate.Handle, out var rect))
            throw new Refusal("Could not verify window bounds.");
        int w = rect.Right - rect.Left, h = rect.Bottom - rect.Top;
        if (w <= 0 || h <= 0 || (long)w * h > 32000000) throw new Refusal("Unsupported window size.");
        using var bitmap = new Bitmap(w, h);
        using (var graphics = Graphics.FromImage(bitmap))
        {
            var context = graphics.GetHdc();
            try
            {
                // No screen-region fallback: it could include a different application.
                if (!PrintWindow(candidate.Handle, context, 2)) throw new Refusal("Window rendering unavailable.");
            }
            finally { graphics.ReleaseHdc(context); }
        }
        Verify(candidate);
        bitmap.Save(path, System.Drawing.Imaging.ImageFormat.Png);
    }

    public void Dispose()
    {
        job.Dispose();
        try
        {
            if (!process.HasExited && !process.WaitForExit(1500)) process.Kill(false);
            if (!process.WaitForExit(1500)) throw new Refusal("Cleanup could not be verified.");
        }
        finally { process.Dispose(); }
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct Limits
    {
        public long ProcessTime, JobTime;
        public uint Flags;
        public UIntPtr Min, Max;
        public uint ProcessLimit;
        public UIntPtr Affinity;
        public uint Priority, Scheduling;
    }
    [StructLayout(LayoutKind.Sequential)]
    private struct ExtendedLimits
    {
        public Limits Basic;
        public ulong Read, Write, Other, ReadBytes, WriteBytes, OtherBytes;
        public UIntPtr ProcessMemory, JobMemory, PeakProcess, PeakJob;
    }
    [StructLayout(LayoutKind.Sequential)]
    private struct Rect { public int Left, Top, Right, Bottom; }
    [StructLayout(LayoutKind.Sequential)]
    private struct GuiThreadInfo
    {
        public int Size, Flags;
        public IntPtr Active, Focus, Capture, MenuOwner, MoveSize, Caret;
        public Rect CaretRect;
    }
    [DllImport("user32.dll")] private static extern bool GetGUIThreadInfo(uint thread, ref GuiThreadInfo info);
    [DllImport("user32.dll")] private static extern short GetAsyncKeyState(int key);
    [DllImport("user32.dll")] private static extern uint MapVirtualKey(uint code, uint type);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    private static extern bool PostMessage(IntPtr h, uint msg, IntPtr w, IntPtr l);
    [DllImport("user32.dll")] private static extern bool ClientToScreen(IntPtr h, ref Point point);
    [DllImport("user32.dll")] private static extern IntPtr WindowFromPoint(Point point);
    private delegate bool EnumWindow(IntPtr handle, IntPtr param);
    [DllImport("user32.dll")] private static extern bool EnumWindows(EnumWindow callback, IntPtr param);
    [DllImport("user32.dll")] private static extern bool GetWindowRect(IntPtr h, out Rect rect);
    [DllImport("user32.dll")] private static extern bool GetClientRect(IntPtr h, out Rect rect);
    [DllImport("user32.dll")] private static extern bool IsWindowVisible(IntPtr h);
    [DllImport("user32.dll")] private static extern bool IsWindowEnabled(IntPtr h);
    [DllImport("user32.dll")] private static extern bool IsIconic(IntPtr h);
    [DllImport("user32.dll")] private static extern int GetWindowLong(IntPtr h, int index);
    [DllImport("user32.dll")] private static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] private static extern bool SetForegroundWindow(IntPtr h);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern int GetClassName(IntPtr h, StringBuilder name, int size);
    [DllImport("user32.dll")] private static extern bool IsChild(IntPtr parent, IntPtr child);
    [DllImport("user32.dll")] private static extern IntPtr GetWindow(IntPtr h, uint command);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    private static extern IntPtr SendMessageTimeout(IntPtr h, uint msg, IntPtr w, IntPtr l, uint flags, uint ms, out UIntPtr result);
    [DllImport("user32.dll")] private static extern uint GetWindowThreadProcessId(IntPtr h, out int pid);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern IntPtr GetProp(IntPtr h, string name);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern bool SetProp(IntPtr h, string name, IntPtr value);
    [DllImport("user32.dll")] private static extern bool PrintWindow(IntPtr h, IntPtr context, int flags);
    [DllImport("user32.dll")] private static extern IntPtr OpenInputDesktop(uint flags, bool inherit, uint access);
    [DllImport("user32.dll")] private static extern bool CloseDesktop(IntPtr desktop);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    private static extern bool GetUserObjectInformation(IntPtr h, int index, StringBuilder name, int size, out int needed);
    [DllImport("wtsapi32.dll")] private static extern bool WTSQuerySessionInformation(IntPtr server, int session, int info, out IntPtr buffer, out int size);
    [DllImport("wtsapi32.dll")] private static extern void WTSFreeMemory(IntPtr buffer);
    [DllImport("kernel32.dll")] private static extern SafeFileHandle CreateJobObject(IntPtr attributes, string? name);
    [DllImport("kernel32.dll")] private static extern bool SetInformationJobObject(SafeFileHandle job, int type, ref ExtendedLimits info, int length);
    [DllImport("kernel32.dll")] private static extern bool AssignProcessToJobObject(SafeFileHandle job, IntPtr process);
}

class Refusal(string reason) : Exception(reason);
sealed class WindowSetChanged() : Refusal("Window set changed. Use supervised window selection and take a fresh snapshot. Inspect any pending result before retrying.");
sealed class WindowChanged() : Refusal("Active window changed. Focus the approved window and take a fresh snapshot.");
sealed class OwnerFailure(string reason) : Refusal("Windows owner verification failed (" + reason + "). Inspect before retrying.")
{
    public string Reason { get; } = reason;
    public (OwnedDesktop.Candidate Child, OwnedDesktop.Candidate Via)? BlockedPath { get; init; }
}
sealed class Unconfirmed(string message, string status, string? reason = null) : Refusal(message)
{
    public string Status { get; } = status;
    public string? Reason { get; } = reason;
}
sealed class UnknownActivation() : Refusal("Windows activation outcome unknown. Inspect the result before retrying.");
