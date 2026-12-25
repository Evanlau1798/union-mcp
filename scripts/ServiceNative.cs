using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using Microsoft.Win32.SafeHandles;

public sealed class UnionProcessInfo
{
    public int ProcessId;
    public int ParentProcessId;
    public string ExecutablePath;
    public string CommandLine;
    public DateTime CreationDate;
}

public static class UnionServiceNative
{
    private const int ProcessQueryLimitedInformation = 0x1000;
    private const int ProcessCommandLineInformation = 60;
    private const int SystemProcessInformationClass = 5;
    private const int ErrorNotSupported = 50;
    private const int ErrorInvalidParameter = 87;
    private const int ErrorInsufficientBuffer = 122;
    private const int ErrorNoData = 232;
    private const int StatusInfoLengthMismatch = unchecked((int)0xC0000004);
    private const int StatusBufferTooSmall = unchecked((int)0xC0000023);
    private const int StatusBufferOverflow = unchecked((int)0x80000005);

    [StructLayout(LayoutKind.Sequential)]
    private struct FileInfo
    {
        public uint attributes;
        public System.Runtime.InteropServices.ComTypes.FILETIME created, accessed, written;
        public uint volume, sizeHigh, sizeLow, links, indexHigh, indexLow;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct UnicodeString
    {
        public ushort Length;
        public ushort MaximumLength;
        public IntPtr Buffer;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct SystemProcessInfoHeader
    {
        public uint NextEntryOffset;
        public uint NumberOfThreads;
        public long WorkingSetPrivateSize;
        public uint HardFaultCount;
        public uint NumberOfThreadsHighWatermark;
        public ulong CycleTime;
        public long CreateTime;
        public long UserTime;
        public long KernelTime;
        public UnicodeString ImageName;
        public int BasePriority;
        public IntPtr UniqueProcessId;
        public IntPtr InheritedFromUniqueProcessId;
    }

    [DllImport("shell32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern IntPtr CommandLineToArgvW(string command, out int count);

    [DllImport("kernel32.dll")]
    private static extern IntPtr LocalFree(IntPtr value);

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern SafeFileHandle CreateFile(
        string path, uint access, uint share, IntPtr attributes, uint mode, uint flags, IntPtr template);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool GetFileInformationByHandle(SafeFileHandle handle, out FileInfo info);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern SafeProcessHandle OpenProcess(int access, bool inherit, int pid);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool GetProcessTimes(
        SafeProcessHandle process, out long created, out long exit, out long kernel, out long user);

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern bool QueryFullProcessImageNameW(
        SafeProcessHandle process, int flags, StringBuilder buffer, ref int size);

    [DllImport("ntdll.dll")]
    private static extern int NtQueryInformationProcess(
        SafeProcessHandle process, int infoClass, IntPtr buffer, int length, out int returnLength);

    [DllImport("ntdll.dll")]
    private static extern int NtQuerySystemInformation(
        int infoClass, IntPtr buffer, int length, out int returnLength);

    [DllImport("iphlpapi.dll")]
    private static extern uint GetExtendedTcpTable(
        IntPtr tcpTable, ref int outBufLen, bool sort, int ipVersion, int tableClass, uint reserved);

    public static string FileIdentity(string path)
    {
        using (var handle = CreateFile(path, 0, 7, IntPtr.Zero, 3, 0x02000000, IntPtr.Zero))
        {
            FileInfo info;
            if (handle.IsInvalid || !GetFileInformationByHandle(handle, out info))
                throw new IOException("Cannot verify filesystem identity.");
            return String.Format("{0:X8}:{1:X8}{2:X8}", info.volume, info.indexHigh, info.indexLow);
        }
    }

    public static string[] ParseCommandLine(string command)
    {
        if (command == null)
            throw new ArgumentNullException("command");
        int count;
        var pointer = CommandLineToArgvW(command, out count);
        if (pointer == IntPtr.Zero)
            throw new InvalidOperationException("Cannot inspect process arguments.");
        try
        {
            var values = new string[count];
            for (int i = 0; i < count; i++)
                values[i] = Marshal.PtrToStringUni(Marshal.ReadIntPtr(pointer, i * IntPtr.Size));
            return values;
        }
        finally
        {
            LocalFree(pointer);
        }
    }

    private static string ReadImagePath(SafeProcessHandle process, StringBuilder scratch)
    {
        scratch.Clear();
        int size = scratch.Capacity;
        if (QueryFullProcessImageNameW(process, 0, scratch, ref size))
            return scratch.ToString(0, size);
        if (Marshal.GetLastWin32Error() != ErrorInsufficientBuffer)
            return null;
        var large = new StringBuilder(32768);
        size = large.Capacity;
        return QueryFullProcessImageNameW(process, 0, large, ref size) ? large.ToString(0, size) : null;
    }

    private static string ReadCommandLineFromBuffer(IntPtr buffer, int bufferLen)
    {
        var us = (UnicodeString)Marshal.PtrToStructure(buffer, typeof(UnicodeString));
        if (us.Length == 0 || us.Buffer == IntPtr.Zero || (us.Length & 1) != 0)
            return null;
        long start = us.Buffer.ToInt64();
        long baseAddr = buffer.ToInt64();
        if (start < baseAddr || start + us.Length > baseAddr + bufferLen)
            return null;
        return Marshal.PtrToStringUni(us.Buffer, us.Length / 2);
    }

    private static string ReadCommandLine(SafeProcessHandle process, IntPtr scratch, int scratchLen)
    {
        int retLen;
        int status = NtQueryInformationProcess(process, ProcessCommandLineInformation, scratch, scratchLen, out retLen);
        if (status == 0)
            return ReadCommandLineFromBuffer(scratch, scratchLen);
        if ((status == StatusInfoLengthMismatch || status == StatusBufferTooSmall || status == StatusBufferOverflow)
            && retLen > scratchLen && retLen <= 524288)
        {
            IntPtr larger = Marshal.AllocHGlobal(retLen);
            try
            {
                int actual;
                if (NtQueryInformationProcess(process, ProcessCommandLineInformation, larger, retLen, out actual) == 0)
                    return ReadCommandLineFromBuffer(larger, retLen);
            }
            finally
            {
                Marshal.FreeHGlobal(larger);
            }
        }
        return null;
    }

    private static List<SystemProcessInfoHeader> SnapshotKernelProcesses()
    {
        int headerSize = Marshal.SizeOf(typeof(SystemProcessInfoHeader));
        int bufLen = 512 * 1024;
        const int maxBufLen = 64 * 1024 * 1024;
        for (int attempt = 0; attempt < 8; attempt++)
        {
            IntPtr buf = Marshal.AllocHGlobal(bufLen);
            try
            {
                int retLen;
                int status = NtQuerySystemInformation(SystemProcessInformationClass, buf, bufLen, out retLen);
                if (status == StatusInfoLengthMismatch || status == StatusBufferTooSmall || status == StatusBufferOverflow)
                {
                    if ((long)retLen > maxBufLen || bufLen >= maxBufLen)
                        throw new InvalidOperationException("Process table snapshot exceeds safe bound.");
                    long next = Math.Min((long)maxBufLen, Math.Max((long)retLen + 65536L, (long)bufLen * 2L));
                    bufLen = (int)next;
                    continue;
                }
                if (status != 0)
                    throw new InvalidOperationException(String.Format("NtQuerySystemInformation failed: 0x{0:X8}.", status));
                int validLen = retLen > 0 && retLen <= bufLen ? retLen : bufLen;
                var rows = new List<SystemProcessInfoHeader>(256);
                long offset = 0;
                while (true)
                {
                    if (offset < 0 || offset + headerSize > validLen)
                        throw new InvalidDataException("Truncated process snapshot entry.");
                    var entry = (SystemProcessInfoHeader)Marshal.PtrToStructure(
                        new IntPtr(buf.ToInt64() + offset), typeof(SystemProcessInfoHeader));
                    rows.Add(entry);
                    if (entry.NextEntryOffset == 0)
                        break;
                    if (entry.NextEntryOffset < (uint)headerSize || offset + entry.NextEntryOffset > validLen)
                        throw new InvalidDataException("Invalid process snapshot link offset.");
                    offset += entry.NextEntryOffset;
                }
                return rows;
            }
            finally
            {
                Marshal.FreeHGlobal(buf);
            }
        }
        throw new InvalidOperationException("Could not capture a consistent process snapshot.");
    }

    public static UnionProcessInfo[] ListProcesses()
    {
        var entries = SnapshotKernelProcesses();
        var list = new List<UnionProcessInfo>(entries.Count);
        var pathBuf = new StringBuilder(1024);
        const int cmdBufLen = 66560;
        IntPtr cmdBuf = Marshal.AllocHGlobal(cmdBufLen);
        try
        {
            foreach (var entry in entries)
            {
                int pid = unchecked((int)entry.UniqueProcessId.ToInt64());
                int ppid = unchecked((int)entry.InheritedFromUniqueProcessId.ToInt64());
                var row = new UnionProcessInfo
                {
                    ProcessId = pid,
                    ParentProcessId = ppid,
                    CreationDate = entry.CreateTime > 0 ? DateTime.FromFileTimeUtc(entry.CreateTime) : DateTime.MinValue
                };
                if (pid > 4)
                {
                    using (var process = OpenProcess(ProcessQueryLimitedInformation, false, pid))
                    {
                        if (!process.IsInvalid)
                        {
                            long created, exit, kernel, user;
                            if (GetProcessTimes(process, out created, out exit, out kernel, out user) && exit == 0
                                && (entry.CreateTime <= 0 || created == entry.CreateTime))
                            {
                                row.CreationDate = DateTime.FromFileTimeUtc(created);
                                row.ExecutablePath = ReadImagePath(process, pathBuf);
                                row.CommandLine = ReadCommandLine(process, cmdBuf, cmdBufLen);
                            }
                        }
                    }
                }
                list.Add(row);
            }
        }
        finally
        {
            Marshal.FreeHGlobal(cmdBuf);
        }
        return list.ToArray();
    }

    public static UnionProcessInfo GetProcess(int pid)
    {
        if (pid <= 0) return null;
        using (var process = OpenProcess(ProcessQueryLimitedInformation, false, pid))
        {
            if (process.IsInvalid)
            {
                int err = Marshal.GetLastWin32Error();
                if (err == ErrorInvalidParameter) return null;
                throw new Win32Exception(err);
            }
            long created, exit, kernel, user;
            if (!GetProcessTimes(process, out created, out exit, out kernel, out user))
                throw new Win32Exception(Marshal.GetLastWin32Error());
            if (exit != 0) return null;
            var pathBuf = new StringBuilder(1024);
            const int cmdBufLen = 66560;
            IntPtr cmdBuf = Marshal.AllocHGlobal(cmdBufLen);
            try
            {
                return new UnionProcessInfo
                {
                    ProcessId = pid,
                    CreationDate = DateTime.FromFileTimeUtc(created),
                    ExecutablePath = ReadImagePath(process, pathBuf),
                    CommandLine = ReadCommandLine(process, cmdBuf, cmdBufLen)
                };
            }
            finally
            {
                Marshal.FreeHGlobal(cmdBuf);
            }
        }
    }

    public static Dictionary<int, int> ProcessParents()
    {
        var entries = SnapshotKernelProcesses();
        var map = new Dictionary<int, int>(entries.Count);
        foreach (var entry in entries)
        {
            int pid = unchecked((int)entry.UniqueProcessId.ToInt64());
            int ppid = unchecked((int)entry.InheritedFromUniqueProcessId.ToInt64());
            map[pid] = ppid;
        }
        return map;
    }

    public static int[] ListeningOwners(int port)
    {
        if (port < 1 || port > 65535)
            throw new ArgumentOutOfRangeException("port", "TCP port must be in 1..65535.");
        var seen = new HashSet<int>();
        var owners = new List<int>();
        foreach (int af in new[] { 2, 23 })
        {
            int len = 0;
            uint err = GetExtendedTcpTable(IntPtr.Zero, ref len, false, af, 3, 0);
            if (err == ErrorNoData || (af == 23 && err == ErrorNotSupported))
                continue;
            if (err != ErrorInsufficientBuffer || len < 4)
                throw new Win32Exception(err != 0 ? (int)err : ErrorInvalidParameter);
            for (int attempt = 0; attempt < 4; attempt++)
            {
                int allocLen = len;
                if (allocLen < 4)
                    throw new InvalidDataException("Invalid TCP table buffer length.");
                IntPtr buf = Marshal.AllocHGlobal(allocLen);
                try
                {
                    err = GetExtendedTcpTable(buf, ref len, false, af, 3, 0);
                    if (err == ErrorInsufficientBuffer)
                        continue;
                    if (err == ErrorNoData || (af == 23 && err == ErrorNotSupported))
                        break;
                    if (err != 0)
                        throw new Win32Exception((int)err);
                    int count = Marshal.ReadInt32(buf);
                    int rowSize = af == 2 ? 24 : 56;
                    if (count < 0 || 4L + (long)count * rowSize > allocLen)
                        throw new InvalidDataException("TCP table count exceeds allocated buffer.");
                    int portOff = af == 2 ? 8 : 20;
                    int pidOff = af == 2 ? 20 : 52;
                    for (int i = 0; i < count; i++)
                    {
                        IntPtr row = IntPtr.Add(buf, 4 + i * rowSize);
                        int rawPort = Marshal.ReadInt32(row, portOff);
                        int localPort = ((rawPort & 0xFF) << 8) | ((rawPort >> 8) & 0xFF);
                        if (localPort == port)
                        {
                            int ownerPid = Marshal.ReadInt32(row, pidOff);
                            if (seen.Add(ownerPid))
                                owners.Add(ownerPid);
                        }
                    }
                    break;
                }
                finally
                {
                    Marshal.FreeHGlobal(buf);
                }
            }
            if (err == ErrorInsufficientBuffer)
                throw new Win32Exception(ErrorInsufficientBuffer);
        }
        return owners.ToArray();
    }
}
