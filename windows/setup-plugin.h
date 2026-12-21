#pragma once
#define UNICODE
#define _UNICODE
#include <windows.h>
#include <wchar.h>

// NSIS Unicode plug-in ABI. The installer loads this private, bundled module
// before the application or any user extensions are available.
typedef struct Argument {
    struct Argument *next;
    WCHAR value[1];
} Argument;
#define ENTRY(name) __declspec(dllexport) void __cdecl name(HWND parent, int capacity, \
    WCHAR *variables, Argument **stack, void *extra)
#define UNUSED_PARAMETERS() do { (void)capacity; (void)variables; (void)extra; } while (0)

static inline void pop(Argument **stack, WCHAR *text, int count) {
    Argument *arg = *stack;
    *stack = arg->next;
    lstrcpynW(text, arg->value, count);
    GlobalFree(arg);
}

static inline HWND popWindow(Argument **stack) {
    WCHAR number[32];
    pop(stack, number, ARRAYSIZE(number));
    return (HWND)(UINT_PTR)wcstoull(number, NULL, 10);
}
