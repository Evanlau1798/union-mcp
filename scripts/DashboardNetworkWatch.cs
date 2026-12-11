using System;
using System.Net.NetworkInformation;
using System.Runtime.InteropServices;
using System.Runtime.InteropServices.ComTypes;

// Windows SDK netlistmgr.h, INetworkEvents. Method order follows the COM vtable.
[ComVisible(true), Guid("DCB00004-570F-4A9B-8D69-199FDBA5723B"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
public interface INetworkEvents
{
    void NetworkAdded(Guid id);
    void NetworkDeleted(Guid id);
    void NetworkConnectivityChanged(Guid id, int connectivity);
    void NetworkPropertyChanged(Guid id, int flags);
}

[ComVisible(true), ClassInterface(ClassInterfaceType.None)]
public sealed class DashboardNetworkWatch : INetworkEvents
{
    public void NetworkAdded(Guid id) { Changed(); }
    public void NetworkDeleted(Guid id) { Changed(); }
    public void NetworkConnectivityChanged(Guid id, int connectivity) { if (connectivity == 0) Changed(); }
    public void NetworkPropertyChanged(Guid id, int flags)
    {
        const int ConnectionOrCategory = 0x01 | 0x10;
        if ((flags & ConnectionOrCategory) != 0) Changed();
    }

    private static void Changed() { Console.WriteLine("changed"); }

    public static void Run()
    {
        var manager = (IConnectionPointContainer)Activator.CreateInstance(
            Type.GetTypeFromCLSID(new Guid("DCB00C01-570F-4A9B-8D69-199FDBA5723B")));
        var iid = typeof(INetworkEvents).GUID;
        IConnectionPoint events;
        manager.FindConnectionPoint(ref iid, out events);
        int token;
        events.Advise(new DashboardNetworkWatch(), out token);
        try
        {
            NetworkChange.NetworkAddressChanged += delegate { Changed(); };
            Console.WriteLine("ready");
            Console.ReadLine(); // EOF when the dashboard closes or exits unexpectedly.
        }
        finally { events.Unadvise(token); }
    }
}
