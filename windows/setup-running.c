// The process name is only a shortlist. Compare the executable actually mapped
// by the live process, including short paths and installations under a junction.
#include "setup-plugin.h"
#include <tlhelp32.h>

static BOOL sameFile(const WCHAR *target, const WCHAR *running) {
    if (CompareStringOrdinal(target, -1, running, -1, TRUE) == CSTR_EQUAL) return TRUE;
    const DWORD share = FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE;
    HANDLE a = CreateFileW(target, 0, share, NULL, OPEN_EXISTING, 0, NULL);
    if (a == INVALID_HANDLE_VALUE) return FALSE;
    HANDLE b = CreateFileW(running, 0, share, NULL, OPEN_EXISTING, 0, NULL);
    BY_HANDLE_FILE_INFORMATION left, right;
    BOOL match = b != INVALID_HANDLE_VALUE &&
        GetFileInformationByHandle(a, &left) && GetFileInformationByHandle(b, &right) &&
        left.dwVolumeSerialNumber == right.dwVolumeSerialNumber &&
        (left.nFileIndexHigh || left.nFileIndexLow) &&
        left.nFileIndexHigh == right.nFileIndexHigh && left.nFileIndexLow == right.nFileIndexLow;
    if (b != INVALID_HANDLE_VALUE) CloseHandle(b);
    CloseHandle(a);
    return match;
}

// Positive = confirmed PID. Zero = clear. Negative results are distinct from
// a running app: an unavailable snapshot (-1) or a file sharing conflict (-2).
static int runningProcess(const WCHAR *target) {
    const WCHAR *name = wcsrchr(target, L'\\');
    if (!name || !name[1]) return -1;
    HANDLE snapshot = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
    if (snapshot == INVALID_HANDLE_VALUE) return -1;
    PROCESSENTRY32W entry = {.dwSize = sizeof(entry)};
    int result = 0;
    BOOL available = Process32FirstW(snapshot, &entry);
    while (available) {
        if (entry.th32ProcessID != GetCurrentProcessId() && !lstrcmpiW(entry.szExeFile, name + 1)) {
            HANDLE process = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, FALSE, entry.th32ProcessID);
            if (process) {
                WCHAR image[32768];
                DWORD length = ARRAYSIZE(image), status;
                if (QueryFullProcessImageNameW(process, 0, image, &length) && sameFile(target, image) &&
                    GetExitCodeProcess(process, &status) && status == STILL_ACTIVE)
                    result = (int)entry.th32ProcessID;
                CloseHandle(process);
                if (result) break;
            }
        }
        available = Process32NextW(snapshot, &entry);
    }
    if (!available && GetLastError() != ERROR_NO_MORE_FILES) result = -1;
    CloseHandle(snapshot);
    if (result) return result;

    // A protected process might not allow queries. Probe only the target, with
    // no changes to its contents, before attempting the directory transaction.
    HANDLE file = CreateFileW(target, GENERIC_WRITE, FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE,
                              NULL, OPEN_EXISTING, FILE_ATTRIBUTE_NORMAL, NULL);
    if (file == INVALID_HANDLE_VALUE) {
        DWORD error = GetLastError();
        if (error == ERROR_SHARING_VIOLATION || error == ERROR_LOCK_VIOLATION) return -2;
    } else CloseHandle(file);
    return 0;
}

ENTRY(Running) {
    UNUSED_PARAMETERS();
    (void)parent;
    // Replace the input at the top of the NSIS stack with the result.
    int pid = runningProcess((*stack)->value);
    _itow(pid, (*stack)->value, 10);
}
