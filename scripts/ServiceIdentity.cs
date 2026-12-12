using System;
using System.ComponentModel;
using System.Runtime.InteropServices;
using System.Security.Principal;
using Microsoft.Win32.SafeHandles;

// Read the account and creation time using the same read-only process handle.
// CIM method calls for every member of a service tree can take several seconds each.
public static class UnionServiceIdentity
{
    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern SafeProcessHandle OpenProcess(int access, bool inherit, int pid);

    [DllImport("advapi32.dll", SetLastError = true)]
    private static extern bool OpenProcessToken(SafeProcessHandle process, int access, out SafeFileHandle token);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool GetProcessTimes(SafeProcessHandle process, out long created, out long exit,
                                               out long kernel, out long user);

    public static string Owner(int pid, DateTime created)
    {
        using (var process = OpenProcess(0x1000, false, pid)) // PROCESS_QUERY_LIMITED_INFORMATION
        {
            if (process.IsInvalid) throw new Win32Exception();
            long start, exit, kernel, user;
            if (!GetProcessTimes(process, out start, out exit, out kernel, out user)) throw new Win32Exception();
            // CIM datetime has microsecond precision, FILETIME has 100 ns precision.
            if (start / 10 != created.ToFileTimeUtc() / 10 || exit != 0)
                throw new InvalidOperationException("Service process identity changed.");
            SafeFileHandle token;
            if (!OpenProcessToken(process, 8, out token)) throw new Win32Exception(); // TOKEN_QUERY
            using (token)
            using (var identity = new WindowsIdentity(token.DangerousGetHandle()))
                return identity.User.Value;
        }
    }
}
