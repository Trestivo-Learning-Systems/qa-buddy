using System.Diagnostics;
using System.Runtime.InteropServices;

internal static class GracefulClose
{
    // Distinguish this WM_NULL from unrelated responsiveness probes in the fixture.
    internal const int ProbeTag = 0x5142;

    internal static bool Request(IntPtr window, int pid, string property, IntPtr cookie,
        Stopwatch budget, int timeoutMs, Action verify)
    {
        // Wait for a responsive pump with a harmless WM_NULL. If a prompt
        // appeared while waiting, verification must fail before dispatch.
        // Leave time to diagnose a modal handler before the runner deadline.
        long Remaining() => timeoutMs - budget.ElapsedMilliseconds - 200;
        long remaining = Remaining();
        if (remaining <= 0 || SendMessageTimeout(window, 0, (IntPtr)ProbeTag, IntPtr.Zero,
                1 /* SMTO_BLOCK */, (uint)remaining, out _) == IntPtr.Zero)
            return false;
        verify();
        // The last desktop scan can succeed even if the original HWND vanished
        // or was recycled during enumeration. Do no further scans before send.
        if (cookie == IntPtr.Zero || GetWindowThreadProcessId(window, out var current) == 0 ||
            current != pid || GetProp(window, property) != cookie) return false;
        remaining = Remaining();
        return remaining > 0 && Send(window, (uint)remaining);
    }

    // A posted close survives a hung message pump. A timed send withdraws an
    // undispatched message. An already running handler cannot be rolled back.
    // Never retry or fall back to terminating the process.
    internal static bool Send(IntPtr window, uint timeoutMs) =>
        SendMessageTimeout(window, 0x0010 /* WM_CLOSE */, IntPtr.Zero, IntPtr.Zero,
            1 /* SMTO_BLOCK */, timeoutMs, out _) != IntPtr.Zero;

    [DllImport("user32.dll")] private static extern uint GetWindowThreadProcessId(IntPtr window, out int pid);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern IntPtr GetProp(IntPtr window, string name);
    [DllImport("user32.dll", EntryPoint = "SendMessageTimeoutW", ExactSpelling = true)]
    private static extern IntPtr SendMessageTimeout(IntPtr window, uint message,
        IntPtr wParam, IntPtr lParam, uint flags, uint timeout, out UIntPtr result);
}
