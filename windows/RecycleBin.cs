using System.Runtime.InteropServices;

namespace Znote;

internal static class RecycleBin
{
    private const string Failed = "无法移到回收站，请检查文件权限和磁盘是否支持回收站。";

    public static void Send(string path)
    {
        if (!OperatingSystem.IsWindows()) throw new IOException(Failed);
        // Folder operations run on the thread pool. Shell file operations need an STA.
        Exception? error = null;
        var thread = new Thread(() => {
            try { Recycle(path); }
            catch (Exception e) { error = e; }
        });
        thread.SetApartmentState(ApartmentState.STA);
        thread.Start();
        thread.Join();
        if (error != null) throw new IOException(Failed, error);
    }

    private static void Recycle(string path)
    {
        if (!OperatingSystem.IsWindows()) throw new IOException(Failed);
        const uint recycleOnDelete = 0x80000, allowUndo = 0x40, noConnectedFiles = 0x2000;
        const uint silent = 4, noConfirmation = 0x10, noErrorUI = 0x400, earlyFailure = 0x100000;
        var clsid = new Guid("3ad05575-8857-4850-9277-11b85bdb8e09");
        var iid = new Guid("43826d1e-e718-42ee-bc55-a1e261c37bfe"); // IShellItem
        var operation = (IFileOperation)Activator.CreateInstance(Type.GetTypeFromCLSID(clsid, true)!)!;
        nint item = 0;
        try
        {
            SHCreateItemFromParsingName(path, 0, ref iid, out item);
            operation.SetOperationFlags(recycleOnDelete | allowUndo | noConnectedFiles |
                silent | noConfirmation | noErrorUI | earlyFailure);
            operation.DeleteItem(item, new RecycleOnly());
            operation.PerformOperations();
            operation.GetAnyOperationsAborted(out var aborted);
            if (aborted || Path.Exists(path)) throw new IOException(Failed);
        }
        finally
        {
            if (item != 0) Marshal.Release(item);
            Marshal.FinalReleaseComObject(operation);
        }
    }

    [DllImport("shell32.dll", CharSet = CharSet.Unicode, ExactSpelling = true, PreserveSig = false)]
    private static extern void SHCreateItemFromParsingName(string path, nint context, ref Guid iid, out nint item);

    // Preserve the Windows SDK vtable order. Only the single-item delete path is used.
    [ComImport, Guid("947aab5f-0a5c-4c13-b4d6-4bf7836fc9f8"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IFileOperation
    {
        void Advise(nint sink, out uint cookie);
        void Unadvise(uint cookie);
        void SetOperationFlags(uint flags);
        void SetProgressMessage(nint message);
        void SetProgressDialog(nint dialog);
        void SetProperties(nint properties);
        void SetOwnerWindow(nint window);
        void ApplyPropertiesToItem(nint item);
        void ApplyPropertiesToItems(nint items);
        void RenameItem(nint item, nint name, nint sink);
        void RenameItems(nint items, nint name);
        void MoveItem(nint item, nint folder, nint name, nint sink);
        void MoveItems(nint items, nint folder);
        void CopyItem(nint item, nint folder, nint name, nint sink);
        void CopyItems(nint items, nint folder);
        void DeleteItem(nint item, [MarshalAs(UnmanagedType.Interface)] IFileOperationProgressSink sink);
        void DeleteItems(nint items);
        void NewItem(nint folder, uint attributes, nint name, nint template, nint sink);
        void PerformOperations();
        void GetAnyOperationsAborted([MarshalAs(UnmanagedType.Bool)] out bool aborted);
    }
}

[ComVisible(true), Guid("04b0f1a7-9490-44bc-96e1-4296a31252e2"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
public interface IFileOperationProgressSink
{
    void StartOperations();
    void FinishOperations(int status);
    void PreRenameItem(uint flags, nint item, nint name);
    void PostRenameItem(uint flags, nint item, nint name, int status, nint result);
    void PreMoveItem(uint flags, nint item, nint folder, nint name);
    void PostMoveItem(uint flags, nint item, nint folder, nint name, int status, nint result);
    void PreCopyItem(uint flags, nint item, nint folder, nint name);
    void PostCopyItem(uint flags, nint item, nint folder, nint name, int status, nint result);
    [PreserveSig] int PreDeleteItem(uint flags, nint item);
    void PostDeleteItem(uint flags, nint item, int status, nint result);
    void PreNewItem(uint flags, nint folder, nint name);
    void PostNewItem(uint flags, nint folder, nint name, nint template, uint attributes, int status, nint result);
    void UpdateProgress(uint total, uint done);
    void ResetTimer();
    void PauseTimer();
    void ResumeTimer();
}

[ComVisible(true), ClassInterface(ClassInterfaceType.None)]
public sealed class RecycleOnly : IFileOperationProgressSink
{
    // Veto a permanent delete if the shell cannot recycle this particular item.
    public int PreDeleteItem(uint flags, nint item)
    {
        const uint recycle = 0x80; // TSF_DELETE_RECYCLE_IF_POSSIBLE
        return (flags & recycle) != 0 ? 0 : unchecked((int)0x80004004); // E_ABORT
    }

    public void StartOperations() { }
    public void FinishOperations(int status) { }
    public void PreRenameItem(uint flags, nint item, nint name) { }
    public void PostRenameItem(uint flags, nint item, nint name, int status, nint result) { }
    public void PreMoveItem(uint flags, nint item, nint folder, nint name) { }
    public void PostMoveItem(uint flags, nint item, nint folder, nint name, int status, nint result) { }
    public void PreCopyItem(uint flags, nint item, nint folder, nint name) { }
    public void PostCopyItem(uint flags, nint item, nint folder, nint name, int status, nint result) { }
    public void PostDeleteItem(uint flags, nint item, int status, nint result) { }
    public void PreNewItem(uint flags, nint folder, nint name) { }
    public void PostNewItem(uint flags, nint folder, nint name, nint template, uint attributes, int status, nint result) { }
    public void UpdateProgress(uint total, uint done) { }
    public void ResetTimer() { }
    public void PauseTimer() { }
    public void ResumeTimer() { }
}
