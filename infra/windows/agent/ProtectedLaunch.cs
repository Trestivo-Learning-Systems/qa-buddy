using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text;
using Microsoft.Win32.SafeHandles;

// Assign the job as part of creation. Assigning after Process.Start races
// descendants started by the client's very first instructions.
internal static class ProtectedLaunch
{
    [StructLayout(LayoutKind.Sequential)]
    private struct StartupInfoEx
    {
        public int Size;
        public IntPtr Reserved, Desktop, Title;
        public int X, Y, Width, Height, Columns, Rows, Fill, Flags;
        public ushort Show, ReservedSize;
        public IntPtr ReservedBytes, Input, Output, Error, Attributes;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct ProcessInfo
    {
        public IntPtr ProcessHandle, ThreadHandle;
        public int Pid, Tid;
    }

    [DllImport("kernel32.dll")]
    private static extern bool InitializeProcThreadAttributeList(IntPtr list, int count, int flags, ref nuint size);
    [DllImport("kernel32.dll")]
    private static extern bool UpdateProcThreadAttribute(IntPtr list, int flags, nuint attribute,
        ref IntPtr value, nuint size, IntPtr previous, IntPtr returned);
    [DllImport("kernel32.dll")]
    private static extern void DeleteProcThreadAttributeList(IntPtr list);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode)]
    private static extern bool CreateProcess(string application, StringBuilder command,
        IntPtr processAttributes, IntPtr threadAttributes, bool inherit, uint flags,
        IntPtr environment, string directory, ref StartupInfoEx startup, out ProcessInfo info);
    [DllImport("kernelbase.dll")]
    private static extern bool CompareObjectHandles(SafeProcessHandle first, SafeProcessHandle second);
    [DllImport("kernel32.dll")]
    private static extern bool IsProcessInJob(SafeProcessHandle process, SafeFileHandle job, out bool member);

    internal static Process Start(string path, SafeFileHandle job)
    {
        nuint bytes = 0;
        InitializeProcThreadAttributeList(0, 1, 0, ref bytes);
        if (bytes == 0) throw new Refusal("Cannot prepare protected launch.");
        var list = Marshal.AllocHGlobal(checked((int)bytes));
        bool initialized = false;
        try
        {
            initialized = InitializeProcThreadAttributeList(list, 1, 0, ref bytes);
            var handle = job.DangerousGetHandle();
            const nuint JobList = 0x0002000D;
            const uint ExtendedStartup = 0x00080000, NoWindow = 0x08000000;
            var startup = new StartupInfoEx { Size = Marshal.SizeOf<StartupInfoEx>(), Attributes = list };
            // No inherited handles, including the agent's protocol streams.
            if (!initialized || !UpdateProcThreadAttribute(list, 0, JobList, ref handle,
                    (nuint)IntPtr.Size, 0, 0) ||
                !CreateProcess(path, new StringBuilder("\"" + path + "\""), 0, 0, false,
                    ExtendedStartup | NoWindow, 0, Path.GetDirectoryName(path)!, ref startup, out var info))
                throw new Refusal("Cannot start the application in a protected job.");
            using var thread = new SafeFileHandle(info.ThreadHandle, true);
            using var original = new SafeProcessHandle(info.ProcessHandle, true);
            var process = Process.GetProcessById(info.Pid);
            try
            {
                // Pin the managed handle while the original is still held.
                if (!CompareObjectHandles(original, process.SafeHandle) ||
                    !IsProcessInJob(process.SafeHandle, job, out var member) || !member || process.HasExited)
                    throw new Refusal("Cannot verify protected process membership.");
                return process;
            }
            catch
            {
                process.Dispose();
                throw;
            }
        }
        finally
        {
            if (initialized) DeleteProcThreadAttributeList(list);
            Marshal.FreeHGlobal(list);
            GC.KeepAlive(job);
        }
    }
}
