#define WIN32_LEAN_AND_MEAN
#include <winsock2.h>
#include <windows.h>
#include <aclapi.h>
#include <sddl.h>
#include <userenv.h>
#include <stdio.h>
#include <string.h>
#include <wchar.h>

#ifndef PROC_THREAD_ATTRIBUTE_ALL_APPLICATION_PACKAGES_POLICY
#define PROC_THREAD_ATTRIBUTE_ALL_APPLICATION_PACKAGES_POLICY ProcThreadAttributeValue(15, FALSE, TRUE, FALSE)
#endif
#ifndef PROCESS_CREATION_ALL_APPLICATION_PACKAGES_OPT_OUT
#define PROCESS_CREATION_ALL_APPLICATION_PACKAGES_OPT_OUT 1
#endif

#define START_FAILURE 125
#define LIMIT_FAILURE 126
#define MAX_COMMAND 32767
#define MAX_INSPECT_PATH 4096
#define MAX_INSPECT_ENTRIES 20000
#define INSPECT_INTERVAL_MS 50
#define MAX_POLICY_BYTES (1024ull * 1024 * 1024)

typedef enum { BUDGET_OK, BUDGET_EXCEEDED, BUDGET_UNAVAILABLE } BudgetState;

static DWORD grant(const wchar_t *file, PSID sid, DWORD access, DWORD inherit) {
    PACL previous = NULL, updated = NULL;
    PSECURITY_DESCRIPTOR descriptor = NULL;
    EXPLICIT_ACCESSW ace = {0};
    DWORD result = GetNamedSecurityInfoW(file, SE_FILE_OBJECT, DACL_SECURITY_INFORMATION,
        NULL, NULL, &previous, NULL, &descriptor);
    if (result != ERROR_SUCCESS) return result;
    ace.grfAccessPermissions = access;
    ace.grfAccessMode = GRANT_ACCESS;
    ace.grfInheritance = inherit;
    ace.Trustee.TrusteeForm = TRUSTEE_IS_SID;
    ace.Trustee.TrusteeType = TRUSTEE_IS_WELL_KNOWN_GROUP;
    ace.Trustee.ptstrName = (wchar_t *)sid;
    result = SetEntriesInAclW(1, &ace, previous, &updated);
    if (result == ERROR_SUCCESS) {
        result = SetNamedSecurityInfoW((wchar_t *)file, SE_FILE_OBJECT, DACL_SECURITY_INFORMATION,
            NULL, NULL, updated, NULL);
    }
    LocalFree(updated);
    LocalFree(descriptor);
    return result;
}

static DWORD integrity_label(const wchar_t *path, const wchar_t *sddl) {
    BOOL present = FALSE, defaulted = FALSE;
    PACL label = NULL;
    PSECURITY_DESCRIPTOR descriptor = NULL;
    if (!ConvertStringSecurityDescriptorToSecurityDescriptorW(sddl,
            SDDL_REVISION_1, &descriptor, NULL)) return GetLastError();
    DWORD result = GetSecurityDescriptorSacl(descriptor, &present, &label, &defaulted) && present
        ? SetNamedSecurityInfoW((wchar_t *)path, SE_FILE_OBJECT, LABEL_SECURITY_INFORMATION,
            NULL, NULL, NULL, label) : ERROR_INVALID_SECURITY_DESCR;
    LocalFree(descriptor);
    return result;
}

static BOOL parent_path(const wchar_t *path, wchar_t *parent) {
    if (wcslen(path) >= MAX_PATH) return FALSE;
    wcscpy(parent, path);
    wchar_t *slash = wcsrchr(parent, L'\\');
    if (!slash || slash <= parent + 2) return FALSE;
    *slash = 0;
    return TRUE;
}

static BOOL is_child_of(const wchar_t *directory, const wchar_t *file) {
    size_t length = wcslen(directory);
    return wcslen(file) > length && file[length] == L'\\' && _wcsnicmp(directory, file, length) == 0;
}

static BOOL parse_limit(const wchar_t *value, ULONGLONG *amount) {
    wchar_t *end;
    unsigned long long bytes = wcstoull(value, &end, 10);
    if (end == value || *end || bytes == 0 || bytes > MAX_POLICY_BYTES) return FALSE;
    *amount = bytes;
    return TRUE;
}

static BudgetState budget_tree(wchar_t *full, size_t length, ULONGLONG limit,
                               ULONGLONG *used, unsigned int *entries, unsigned int depth) {
    if (length + 3 >= MAX_INSPECT_PATH || depth > 96) return BUDGET_EXCEEDED;
    wcscpy(full + length, L"\\*");
    WIN32_FIND_DATAW entry;
    HANDLE files = FindFirstFileW(full, &entry);
    if (files == INVALID_HANDLE_VALUE) {
        DWORD error = GetLastError();
        return error == ERROR_FILE_NOT_FOUND || error == ERROR_PATH_NOT_FOUND ?
            BUDGET_OK : BUDGET_UNAVAILABLE;
    }
    BudgetState state = BUDGET_OK;
    do {
        if (wcscmp(entry.cFileName, L".") == 0 || wcscmp(entry.cFileName, L"..") == 0) continue;
        if (++*entries > MAX_INSPECT_ENTRIES) { state = BUDGET_EXCEEDED; break; }
        if (entry.dwFileAttributes & FILE_ATTRIBUTE_REPARSE_POINT) continue;
        if (entry.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY) {
            size_t child_length = length + 1 + wcslen(entry.cFileName);
            if (child_length >= MAX_INSPECT_PATH) { state = BUDGET_EXCEEDED; break; }
            full[length] = L'\\';
            wcscpy(full + length + 1, entry.cFileName);
            state = budget_tree(full, child_length, limit, used, entries, depth + 1);
            if (state != BUDGET_OK) break;
        } else {
            ULONGLONG bytes = ((ULONGLONG)entry.nFileSizeHigh << 32) | entry.nFileSizeLow;
            if (bytes > limit - *used) { state = BUDGET_EXCEEDED; break; }
            *used += bytes;
        }
    } while (FindNextFileW(files, &entry));
    if (state == BUDGET_OK && GetLastError() != ERROR_NO_MORE_FILES) state = BUDGET_UNAVAILABLE;
    FindClose(files);
    return state;
}

static BudgetState directory_budget(const wchar_t *directory, ULONGLONG limit) {
    wchar_t full[MAX_INSPECT_PATH];
    size_t length = wcslen(directory);
    if (length < 3 || directory[1] != L':' || directory[2] != L'\\' || length + 4 >= MAX_INSPECT_PATH)
        return BUDGET_UNAVAILABLE;
    wcscpy(full, L"\\\\?\\");
    wcscat(full, directory);
    DWORD attributes = GetFileAttributesW(full);
    if (attributes == INVALID_FILE_ATTRIBUTES || !(attributes & FILE_ATTRIBUTE_DIRECTORY) ||
        (attributes & FILE_ATTRIBUTE_REPARSE_POINT)) return BUDGET_UNAVAILABLE;
    ULONGLONG used = 0;
    unsigned int entries = 0;
    return budget_tree(full, length + 4, limit, &used, &entries, 0);
}

static BudgetState inspect_budgets(HANDLE job, const wchar_t *project, const wchar_t *temp, ULONGLONG limit) {
    JOBOBJECT_BASIC_AND_IO_ACCOUNTING_INFORMATION accounting;
    if (!QueryInformationJobObject(job, JobObjectBasicAndIoAccountingInformation, &accounting,
            sizeof(accounting), NULL)) return BUDGET_UNAVAILABLE;
    if (accounting.IoInfo.WriteTransferCount > 2 * limit) return BUDGET_EXCEEDED;
    BudgetState project_state = directory_budget(project, limit);
    return project_state == BUDGET_OK ? directory_budget(temp, limit) : project_state;
}

static BOOL append_char(wchar_t **cursor, wchar_t *end, wchar_t value) {
    if (*cursor >= end) return FALSE;
    *(*cursor)++ = value;
    return TRUE;
}

// Quote one argument using the Win32 CRT command-line convention.
static BOOL quote_argument(wchar_t **cursor, wchar_t *end, const wchar_t *arg) {
    if (*arg && !wcspbrk(arg, L" \t\"")) {
        while (*arg) if (!append_char(cursor, end, *arg++)) return FALSE;
        return TRUE;
    }
    if (!append_char(cursor, end, L'"')) return FALSE;
    while (*arg) {
        size_t backslashes = 0;
        while (*arg == L'\\') { ++backslashes; ++arg; }
        size_t escaped = (*arg == L'"' || !*arg) ? backslashes * 2 : backslashes;
        if (*arg == L'"') ++escaped;
        while (escaped--) if (!append_char(cursor, end, L'\\')) return FALSE;
        if (*arg && !append_char(cursor, end, *arg++)) return FALSE;
    }
    return append_char(cursor, end, L'"');
}

static BOOL command_line(wchar_t *buffer, int argc, const wchar_t *const *argv) {
    wchar_t *at = buffer, *end = buffer + MAX_COMMAND - 1;
    for (int i = 0; i < argc; ++i) {
        if ((i && !append_char(&at, end, L' ')) || !quote_argument(&at, end, argv[i])) return FALSE;
    }
    *at = 0;
    return TRUE;
}

static BOOL environment_block(wchar_t *buffer, const wchar_t *temp, const wchar_t *tool_bin) {
    wchar_t windows[MAX_PATH], system[MAX_PATH], comspec[MAX_PATH], search[MAX_PATH * 2 + 2];
    UINT win_length = GetWindowsDirectoryW(windows, MAX_PATH), sys_length = GetSystemDirectoryW(system, MAX_PATH);
    if (!win_length || !sys_length || win_length >= MAX_PATH || sys_length >= MAX_PATH - 9) return FALSE;
    wcscpy(comspec, system);
    wcscat(comspec, L"\\cmd.exe");
    wcscpy(search, system);
    if (*tool_bin) { wcscat(search, L";"); wcscat(search, tool_bin); }
    // Windows 11 26300 refuses an AppContainer child whose block lacks LOCALAPPDATA (error 203).
    const wchar_t *const variables[][2] = {
        {L"COMSPEC", comspec}, {L"GIT_CONFIG_GLOBAL", L"NUL"}, {L"GIT_CONFIG_NOSYSTEM", L"1"},
        {L"GIT_TERMINAL_PROMPT", L"0"}, {L"HOME", temp}, {L"LANG", L"C"}, {L"LOCALAPPDATA", temp},
        {L"NUVORA_ISOLATED", L"1"}, {L"NUVORA_NETWORK", L"offline"}, {L"PATH", search},
        {L"PYTHONDONTWRITEBYTECODE", L"1"}, {L"PYTHONNOUSERSITE", L"1"}, {L"SystemRoot", windows},
        {L"TEMP", temp}, {L"TMP", temp}, {L"USERPROFILE", temp}, {L"windir", windows},
    };
    wchar_t *at = buffer;
    for (size_t i = 0; i < sizeof(variables) / sizeof(variables[0]); ++i) {
        size_t key = wcslen(variables[i][0]), value = wcslen(variables[i][1]);
        if ((size_t)(buffer + MAX_COMMAND - at) < key + value + 3) return FALSE;
        wcscpy(at, variables[i][0]);
        at += key;
        *at++ = L'=';
        wcscpy(at, variables[i][1]);
        at += value + 1;
    }
    *at = 0;
    return TRUE;
}

static BOOL write_marker(const wchar_t *file, const char *text) {
    HANDLE handle = CreateFileW(file, GENERIC_WRITE, 0, NULL, CREATE_NEW, FILE_ATTRIBUTE_NORMAL, NULL);
    if (handle == INVALID_HANDLE_VALUE) return FALSE;
    DWORD bytes = 0, size = (DWORD)strlen(text);
    BOOL result = WriteFile(handle, text, size, &bytes, NULL) && bytes == size;
    CloseHandle(handle);
    return result;
}

static BOOL read_seed(const wchar_t *file) {
    HANDLE handle = CreateFileW(file, GENERIC_READ, FILE_SHARE_READ, NULL, OPEN_EXISTING, FILE_ATTRIBUTE_NORMAL, NULL);
    if (handle == INVALID_HANDLE_VALUE) return FALSE;
    char text[5];
    DWORD bytes = 0;
    BOOL result = ReadFile(handle, text, sizeof(text), &bytes, NULL) && bytes == 4 && memcmp(text, "seed", 4) == 0;
    CloseHandle(handle);
    return result;
}

static BOOL denied_file(const wchar_t *file, DWORD access) {
    HANDLE handle = CreateFileW(file, access, FILE_SHARE_READ, NULL, OPEN_EXISTING, FILE_ATTRIBUTE_NORMAL, NULL);
    if (handle == INVALID_HANDLE_VALUE) return GetLastError() == ERROR_ACCESS_DENIED;
    CloseHandle(handle);
    return FALSE;
}

static BOOL limited_memory(const wchar_t *value) {
    ULONGLONG limit;
    if (!parse_limit(value, &limit)) return FALSE;
    LPVOID ordinary = VirtualAlloc(NULL, 1024 * 1024, MEM_RESERVE | MEM_COMMIT, PAGE_READWRITE);
    if (!ordinary) return FALSE;
    VirtualFree(ordinary, 0, MEM_RELEASE);
    LPVOID excessive = VirtualAlloc(NULL, (SIZE_T)limit + 65536, MEM_RESERVE | MEM_COMMIT, PAGE_READWRITE);
    if (!excessive) return TRUE;
    VirtualFree(excessive, 0, MEM_RELEASE);
    return FALSE;
}

static BOOL check_network(unsigned short port) {
    WSADATA data;
    if (WSAStartup(MAKEWORD(2, 2), &data) != 0) return FALSE;
    SOCKET socket_handle = socket(AF_INET, SOCK_STREAM, IPPROTO_TCP);
    BOOL denied = FALSE;
    if (socket_handle != INVALID_SOCKET) {
        struct sockaddr_in server = {0};
        server.sin_family = AF_INET;
        server.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
        server.sin_port = htons(port);
        denied = connect(socket_handle, (struct sockaddr *)&server, sizeof(server)) == SOCKET_ERROR &&
            WSAGetLastError() == WSAEACCES;
        closesocket(socket_handle);
    } else {
        denied = WSAGetLastError() == WSAEACCES;
    }
    WSACleanup();
    return denied;
}

static int child_check(int argc, const wchar_t *const *argv) {
    if (argc != 8 || !denied_file(argv[2], GENERIC_READ) || !denied_file(argv[2], GENERIC_WRITE)) return 21;
    BOOL contained = FALSE;
    if (!IsProcessInJob(GetCurrentProcess(), NULL, &contained) || !contained) return 22;
    if (!read_seed(L"seed.txt") || !write_marker(L"verified.txt", "project") || !write_marker(argv[4], "temp")) return 23;
    if (!read_seed(argv[6]) || !denied_file(argv[6], GENERIC_WRITE)) return 25;
    if (!limited_memory(argv[7])) return 26;
    return check_network((unsigned short)wcstoul(argv[5], NULL, 10)) ? 0 : 24;
}

static SOCKET loopback_listener(unsigned short *port) {
    struct sockaddr_in address = {0};
    int length = sizeof(address);
    address.sin_family = AF_INET;
    address.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
    SOCKET listener = socket(AF_INET, SOCK_STREAM, IPPROTO_TCP);
    if (listener == INVALID_SOCKET) return listener;
    if (bind(listener, (struct sockaddr *)&address, length) != 0 ||
        listen(listener, 1) != 0 || getsockname(listener, (struct sockaddr *)&address, &length) != 0) {
        closesocket(listener);
        return INVALID_SOCKET;
    }
    *port = ntohs(address.sin_port);
    return listener;
}

static HANDLE inherit_output(DWORD standard) {
    HANDLE inherited = NULL;
    if (!DuplicateHandle(GetCurrentProcess(), GetStdHandle(standard), GetCurrentProcess(),
            &inherited, 0, TRUE, DUPLICATE_SAME_ACCESS)) return INVALID_HANDLE_VALUE;
    return inherited;
}

static BOOL restricted_token(HANDLE process, PSID sid) {
    HANDLE token;
    if (!OpenProcessToken(process, TOKEN_QUERY, &token)) return FALSE;
    DWORD size, container, low_privilege;
    union { TOKEN_APPCONTAINER_INFORMATION value; BYTE storage[1024]; } info;
    union { TOKEN_GROUPS value; BYTE storage[1024]; } groups;
    BOOL valid = GetTokenInformation(token, TokenIsAppContainer, &container, sizeof(container), &size) && container &&
        GetTokenInformation(token, TokenIsLessPrivilegedAppContainer, &low_privilege, sizeof(low_privilege), &size) && low_privilege &&
        GetTokenInformation(token, TokenAppContainerSid, &info, sizeof(info), &size) &&
        info.value.TokenAppContainer && EqualSid(info.value.TokenAppContainer, sid) &&
        GetTokenInformation(token, TokenCapabilities, &groups, sizeof(groups), &size) && groups.value.GroupCount == 0;
    CloseHandle(token);
    return valid;
}

static DWORD WINAPI watch_parent(LPVOID event) {
    char byte;
    DWORD count;
    ReadFile(GetStdHandle(STD_INPUT_HANDLE), &byte, 1, &count, NULL);
    SetEvent((HANDLE)event);
    return 0;
}

static BOOL drain_job(HANDLE job) {
    if (!TerminateJobObject(job, START_FAILURE)) return FALSE;
    for (int retry = 0; retry < 100; ++retry) {
        JOBOBJECT_BASIC_ACCOUNTING_INFORMATION status;
        if (!QueryInformationJobObject(job, JobObjectBasicAccountingInformation, &status, sizeof(status), NULL)) return FALSE;
        if (status.ActiveProcesses == 0) return TRUE;
        Sleep(10);
    }
    return FALSE;
}

static DWORD launch(int argc, const wchar_t *const *argv, BOOL probe) {
    const wchar_t *profile = argv[2], *project = argv[3], *temp = argv[4], *marker = argv[5], *toolchain = argv[6], *program = argv[9];
    ULONGLONG directory_limit, memory_limit;
    if (!parse_limit(argv[7], &directory_limit) || !parse_limit(argv[8], &memory_limit) ||
        memory_limit < 16 * 1024 * 1024) return START_FAILURE;
    PSID sid = NULL;
    HANDLE job = NULL, cancelled = NULL, watcher = NULL;
    HANDLE handles[3] = { INVALID_HANDLE_VALUE, INVALID_HANDLE_VALUE, INVALID_HANDLE_VALUE };
    PROCESS_INFORMATION process = {0};
    STARTUPINFOEXW start = {0};
    JOBOBJECT_EXTENDED_LIMIT_INFORMATION limits = {0};
    SECURITY_ATTRIBUTES inheritable = { sizeof(inheritable), NULL, TRUE };
    static wchar_t command[MAX_COMMAND], environment[MAX_COMMAND];
    wchar_t parent[MAX_PATH], sibling[MAX_PATH], temp_file[MAX_PATH], tool_file[MAX_PATH], tool_bin[MAX_PATH] = {0}, port_text[8];
    const wchar_t *check_args[] = {program, L"--check", NULL, project, temp_file, port_text, tool_file, argv[8]};
    const wchar_t *step = L"profile";
    DWORD result = START_FAILURE, last = ERROR_INVALID_PARAMETER;
    DWORD inheritance = SUB_CONTAINERS_AND_OBJECTS_INHERIT;
    DWORD writable = FILE_GENERIC_READ | FILE_GENERIC_WRITE | FILE_GENERIC_EXECUTE | FILE_DELETE_CHILD | DELETE;
    SIZE_T attribute_size = 0;
    BOOL initialized = FALSE, created_profile = FALSE, winsock = FALSE;
    SOCKET listener = INVALID_SOCKET;
    BudgetState budget = BUDGET_OK;
    HRESULT profile_result = CreateAppContainerProfile(profile, L"Nuvora Command", L"Temporary offline command",
        NULL, 0, &sid);
    if (FAILED(profile_result)) { last = (DWORD)profile_result; goto cleanup; }
    created_profile = TRUE;

    step = L"workspace ACL";
    if (!parent_path(project, parent) || !parent_path(temp, sibling) || _wcsicmp(parent, sibling) != 0 ||
        !parent_path(toolchain, sibling) || _wcsicmp(parent, sibling) != 0 ||
        _wcsicmp(toolchain, project) == 0 || _wcsicmp(toolchain, temp) == 0) goto cleanup;
    DWORD tool_attributes = GetFileAttributesW(toolchain);
    if (tool_attributes == INVALID_FILE_ATTRIBUTES || !(tool_attributes & FILE_ATTRIBUTE_DIRECTORY) ||
        (tool_attributes & FILE_ATTRIBUTE_REPARSE_POINT)) goto cleanup;
    last = grant(parent, sid, FILE_TRAVERSE | FILE_READ_ATTRIBUTES, NO_INHERITANCE);
    if (last != ERROR_SUCCESS) goto cleanup;
    last = integrity_label(project, L"S:(ML;OICI;NW;;;LW)");
    if (last == ERROR_SUCCESS) last = integrity_label(temp, L"S:(ML;OICI;NW;;;LW)");
    if (last == ERROR_SUCCESS) last = integrity_label(toolchain, L"S:(ML;OICI;NW;;;ME)");
    if (last == ERROR_SUCCESS) last = grant(project, sid, writable, inheritance);
    if (last == ERROR_SUCCESS) last = grant(temp, sid, writable, inheritance);
    if (last == ERROR_SUCCESS) last = grant(toolchain, sid, FILE_GENERIC_READ | FILE_GENERIC_EXECUTE, inheritance);
    if (last != ERROR_SUCCESS) goto cleanup;
    if (is_child_of(toolchain, program) && !parent_path(program, tool_bin)) goto cleanup;
    if (probe) {
        step = L"probe";
        if (!*tool_bin || wcslen(temp) >= MAX_PATH - 14 || wcslen(toolchain) >= MAX_PATH - 10) goto cleanup;
        WSADATA data;
        if (WSAStartup(MAKEWORD(2, 2), &data) != 0) goto cleanup;
        winsock = TRUE;
        unsigned short port;
        listener = loopback_listener(&port);
        if (listener == INVALID_SOCKET) goto cleanup;
        _snwprintf(port_text, 8, L"%u", (unsigned int)port);
        wcscpy(temp_file, temp);
        wcscat(temp_file, L"\\verified.txt");
        wcscpy(tool_file, toolchain);
        wcscat(tool_file, L"\\seed.txt");
        check_args[2] = argv[10];
    }

    step = L"command arguments";
    last = ERROR_INVALID_PARAMETER;
    if (!command_line(command, probe ? 8 : argc - 9, probe ? check_args : argv + 9) ||
        !environment_block(environment, temp, tool_bin)) goto cleanup;
    step = L"job";
    job = CreateJobObjectW(NULL, NULL);
    if (!job) { last = GetLastError(); goto cleanup; }
    limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE |
        JOB_OBJECT_LIMIT_ACTIVE_PROCESS | JOB_OBJECT_LIMIT_JOB_MEMORY;
    limits.BasicLimitInformation.ActiveProcessLimit = 32;
    limits.JobMemoryLimit = (SIZE_T)memory_limit;
    if (!SetInformationJobObject(job, JobObjectExtendedLimitInformation, &limits, sizeof(limits))) {
        last = GetLastError(); goto cleanup;
    }
    budget = inspect_budgets(job, project, temp, directory_limit);
    if (budget != BUDGET_OK) goto cleanup;

    step = L"inherited handles";
    handles[0] = CreateFileW(L"NUL", GENERIC_READ, FILE_SHARE_READ | FILE_SHARE_WRITE,
        &inheritable, OPEN_EXISTING, FILE_ATTRIBUTE_NORMAL, NULL);
    handles[1] = inherit_output(STD_OUTPUT_HANDLE);
    handles[2] = inherit_output(STD_ERROR_HANDLE);
    if (handles[0] == INVALID_HANDLE_VALUE || handles[1] == INVALID_HANDLE_VALUE || handles[2] == INVALID_HANDLE_VALUE) {
        last = GetLastError(); goto cleanup;
    }

    step = L"AppContainer attributes";
    SECURITY_CAPABILITIES capabilities = { sid, NULL, 0, 0 };
    DWORD policy = PROCESS_CREATION_ALL_APPLICATION_PACKAGES_OPT_OUT;
    InitializeProcThreadAttributeList(NULL, 3, 0, &attribute_size);
    start.lpAttributeList = HeapAlloc(GetProcessHeap(), 0, attribute_size);
    if (!start.lpAttributeList || !InitializeProcThreadAttributeList(start.lpAttributeList, 3, 0, &attribute_size)) {
        last = GetLastError(); goto cleanup;
    }
    initialized = TRUE;
    if (!UpdateProcThreadAttribute(start.lpAttributeList, 0, PROC_THREAD_ATTRIBUTE_SECURITY_CAPABILITIES,
            &capabilities, sizeof(capabilities), NULL, NULL) ||
        !UpdateProcThreadAttribute(start.lpAttributeList, 0, PROC_THREAD_ATTRIBUTE_ALL_APPLICATION_PACKAGES_POLICY,
            &policy, sizeof(policy), NULL, NULL) ||
        !UpdateProcThreadAttribute(start.lpAttributeList, 0, PROC_THREAD_ATTRIBUTE_HANDLE_LIST,
            handles, sizeof(handles), NULL, NULL)) { last = GetLastError(); goto cleanup; }
    start.StartupInfo.cb = sizeof(start);
    start.StartupInfo.dwFlags = STARTF_USESTDHANDLES;
    start.StartupInfo.hStdInput = handles[0];
    start.StartupInfo.hStdOutput = handles[1];
    start.StartupInfo.hStdError = handles[2];

    step = L"restricted process";
    if (!CreateProcessW(program, command, NULL, NULL, TRUE,
            CREATE_SUSPENDED | CREATE_NO_WINDOW | CREATE_UNICODE_ENVIRONMENT | EXTENDED_STARTUPINFO_PRESENT,
            environment, project, &start.StartupInfo, &process)) { last = GetLastError(); goto cleanup; }
    if (!AssignProcessToJobObject(job, process.hProcess) || !restricted_token(process.hProcess, sid)) {
        last = GetLastError(); goto cleanup;
    }
    cancelled = CreateEventW(NULL, TRUE, FALSE, NULL);
    if (!cancelled || !(watcher = CreateThread(NULL, 0, watch_parent, cancelled, 0, NULL)) ||
        ResumeThread(process.hThread) == (DWORD)-1) { last = GetLastError(); goto cleanup; }
    HANDLE waiting[] = { process.hProcess, cancelled };
    ULONGLONG deadline = GetTickCount64() + 18000;
    DWORD finished;
    for (;;) {
        finished = WaitForMultipleObjects(2, waiting, FALSE, INSPECT_INTERVAL_MS);
        if (finished != WAIT_TIMEOUT) break;
        if (GetTickCount64() >= deadline) goto cleanup;
        budget = inspect_budgets(job, project, temp, directory_limit);
        if (budget != BUDGET_OK) goto cleanup;
    }
    DWORD exit_code;
    if (finished != WAIT_OBJECT_0 || !GetExitCodeProcess(process.hProcess, &exit_code) || !drain_job(job)) goto cleanup;
    budget = inspect_budgets(job, project, temp, directory_limit);
    if (budget != BUDGET_OK) goto cleanup;
    step = L"completion marker";
    if (!write_marker(marker, "completed")) { last = GetLastError(); goto cleanup; }
    result = exit_code;

cleanup:
    if (budget == BUDGET_EXCEEDED && job && drain_job(job) && write_marker(marker, "write-limit"))
        result = LIMIT_FAILURE;
    if (process.hProcess) {
        TerminateProcess(process.hProcess, START_FAILURE);
        CloseHandle(process.hProcess);
        CloseHandle(process.hThread);
    }
    if (job) CloseHandle(job);
    if (watcher) {
        CancelSynchronousIo(watcher);
        WaitForSingleObject(watcher, 1000);
        CloseHandle(watcher);
    }
    if (cancelled) CloseHandle(cancelled);
    if (initialized) DeleteProcThreadAttributeList(start.lpAttributeList);
    if (start.lpAttributeList) HeapFree(GetProcessHeap(), 0, start.lpAttributeList);
    for (int i = 0; i < 3; ++i) if (handles[i] != INVALID_HANDLE_VALUE) CloseHandle(handles[i]);
    if (listener != INVALID_SOCKET) closesocket(listener);
    if (winsock) WSACleanup();
    if (sid) FreeSid(sid);
    if (created_profile) DeleteAppContainerProfile(profile);
    if (result == START_FAILURE) fwprintf(stderr, L"Nuvora AppContainer: %ls (%lu)\n", step, last);
    return result;
}

int wmain(int argc, wchar_t **argv) {
    const wchar_t *const *args = (const wchar_t *const *)argv;
    if (argc >= 2 && wcscmp(argv[1], L"--check") == 0) return child_check(argc, args);
    if (argc == 11 && wcscmp(argv[1], L"--probe") == 0) return (int)launch(argc, args, TRUE);
    if (argc >= 10 && wcscmp(argv[1], L"--run") == 0) return (int)launch(argc, args, FALSE);
    return START_FAILURE;
}
