// Native rendering for the installer. NSIS owns navigation, validation and
// the transaction. Controls keep their Win32 types, names and keyboard input.
#include "setup-plugin.h"
#include <objidl.h>
#include <gdiplus.h>
#include <commctrl.h>
#include <shlobj.h>
#include <stdint.h>

enum { WIDTH=536, HEIGHT=350, FOLD=204, FOOTER=72, BAR_Y=159, REFRESH=41, MINIMIZE=2016 };
enum Kind { TITLE, SUBTITLE, DESCRIPTION, LICENSE_LINK, RESET_LINK, PRIMARY, OPTION, FIELD, DISCLOSURE, BROWSE, MIN_BTN, CLOSE_BTN };
typedef struct { const WCHAR *name; enum Kind kind; int x, y, w, h; } Slot;

// All positions are in effective pixels. Footer controls move together when
// the path and shortcut controls are folded away.
static const Slot slots[] = {
    {L"title", TITLE, 106, 48, 414, 37},
    {L"detail", SUBTITLE, 106, 85, 414, 27},
    {L"primary", PRIMARY, 368, 296, 140, 36},
    {L"license", LICENSE_LINK, 28, 296, 132, 36},
    {L"options", DISCLOSURE, 204, 296, 142, 36},
    {L"location", DESCRIPTION, 28, 134, 210, 24},
    {L"path", FIELD, 39, 170, 368, 22},
    {L"browse", BROWSE, 428, 164, 80, 34},
    {L"default", RESET_LINK, 394, 130, 114, 32},
    {L"fixed", FIELD, 39, 170, 458, 22},
    {L"desktop", OPTION, 28, 210, 152, 34},
    {L"start", OPTION, 191, 210, 162, 34},
    {L"clean", OPTION, 366, 210, 142, 34},
    {L"launch", OPTION, 28, 152, 306, 34},
    {L"min", MIN_BTN, 444, 0, 46, 34},
    {L"close", CLOSE_BTN, 490, 0, 46, 34},
};
static const COLORREF foreground=RGB(24,34,45), secondary=RGB(70,84,100),
    accent=RGB(0,88,162), fieldColor=RGB(255,255,255), footer=RGB(246,248,251);
static const ARGB tick=0xffffffff, tickFill=0xff0067bd, tickEdge=0xff737e8d, focusColor=0xff102b51;
static struct {
    HWND shell, page, progress, minimize, hover, path, options, license;
    HFONT normal, heading, button;
    HBRUSH field;
    HDC background;
    HBITMAP bitmap, oldBitmap;
    ULONG_PTR graphics;
    WCHAR version[64], busy[120];
    int dpi, percent;
    BOOL expanded, finished;
    HICON icon;
} ui;

static int px(int n) { return MulDiv(n, ui.dpi, 96); }

static RECT area(int x, int y, int w, int h) {
    return (RECT){px(x), px(y), px(x+w), px(y+h)};
}

static void fill(HDC dc, RECT rect, COLORREF color) {
    SetDCBrushColor(dc, color);
    FillRect(dc, &rect, GetStockObject(DC_BRUSH));
}

// Use grayscale antialiasing on the backing surface. A focused location
// field continues to use the Windows edit control and the system caret.
static void label(HDC dc, RECT r, const WCHAR *text, HFONT face, COLORREF color, UINT align) {
    if (!text[0]) return;
    SelectObject(dc, face);
    GpGraphics *g=NULL;
    GpFont *font=NULL;
    if (GdipCreateFromHDC(dc,&g)==Ok && GdipCreateFontFromDC(dc,&font)==Ok) {
        GpStringFormat *format=NULL;
        GpSolidFill *brush=NULL;
        GdipCreateSolidFill(0xff000000u | (GetRValue(color)<<16) | (GetGValue(color)<<8) | GetBValue(color), &brush);
        GdipStringFormatGetGenericTypographic(&format);
        GdipSetStringFormatFlags(format,StringFormatFlagsNoWrap);
        GdipSetStringFormatAlign(format,align==DT_CENTER ? StringAlignmentCenter :
            align==DT_RIGHT ? StringAlignmentFar : StringAlignmentNear);
        GdipSetStringFormatLineAlign(format,StringAlignmentCenter);
        GdipSetStringFormatTrimming(format,align==DT_PATH_ELLIPSIS ? StringTrimmingEllipsisPath : StringTrimmingEllipsisCharacter);
        GdipSetTextRenderingHint(g,TextRenderingHintAntiAliasGridFit);
        GpRectF box={r.left,r.top,r.right-r.left,r.bottom-r.top};
        GdipDrawString(g,text,-1,font,&box,format,(GpBrush *)brush);
        GdipDeleteStringFormat(format);
        GdipDeleteBrush((GpBrush *)brush);
        GdipDeleteFont(font);
        GdipDeleteGraphics(g);
        return;
    }
    if (g) GdipDeleteGraphics(g);
    SetBkMode(dc,TRANSPARENT);
    SetTextColor(dc,color);
    DrawTextW(dc,text,-1,&r,DT_SINGLELINE | DT_VCENTER | DT_NOPREFIX | DT_END_ELLIPSIS | align);
}

static HFONT font(int size, int weight, const WCHAR *name) {
    return CreateFontW(-px(size), 0, 0, 0, weight, FALSE, FALSE, FALSE, DEFAULT_CHARSET,
        OUT_DEFAULT_PRECIS, CLIP_DEFAULT_PRECIS, CLEARTYPE_QUALITY, DEFAULT_PITCH, name);
}

// GDI+ works in logical units for the icon, line work and the rounded
// controls. The native edit, type and hit targets use matching pixel bounds.
static GpGraphics *graphics(HDC dc) {
    GpGraphics *g = NULL;
    if (GdipCreateFromHDC(dc,&g)!=Ok) return NULL;
    float scale = ui.dpi/96.f;
    GdipSetPageUnit(g,UnitPixel);
    GdipScaleWorldTransform(g,scale,scale,MatrixOrderAppend);
    GdipSetSmoothingMode(g,SmoothingModeAntiAlias);
    GdipSetPixelOffsetMode(g,PixelOffsetModeHalf);
    return g;
}

static void panel(GpGraphics *g, float x, float y, float w, float h, float radius,
                  ARGB inside, ARGB edge) {
    if (!g || w<=0 || h<=0) return;
    float d = fminf(2*radius,fminf(w,h));
    GpPath *path = NULL;
    GdipCreatePath(FillModeWinding,&path);
    GdipAddPathArc(path,x,y,d,d,180,90);
    GdipAddPathArc(path,x+w-d,y,d,d,270,90);
    GdipAddPathArc(path,x+w-d,y+h-d,d,d,0,90);
    GdipAddPathArc(path,x,y+h-d,d,d,90,90);
    GdipClosePathFigure(path);
    if (inside) {
        GpSolidFill *brush=NULL;
        GdipCreateSolidFill(inside,&brush);
        GdipFillPath(g,(GpBrush *)brush,path);
        GdipDeleteBrush((GpBrush *)brush);
    }
    if (edge) {
        GpPen *pen = NULL;
        GdipCreatePen1(edge,1,UnitWorld,&pen);
        GdipDrawPath(g,pen,path);
        GdipDeletePen(pen);
    }
    GdipDeletePath(path);
}

static void stroke(GpGraphics *g, ARGB color, float weight, const GpPointF *points, int count) {
    if (!g) return;
    GpPen *pen = NULL;
    GdipCreatePen1(color,weight,UnitWorld,&pen);
    GdipSetPenLineCap197819(pen,LineCapRound,LineCapRound,DashCapRound);
    GdipSetPenLineJoin(pen, LineJoinRound);
    GdipDrawLines(g,pen,points,count);
    GdipDeletePen(pen);
}

#define STROKE(g, color, weight, ...) do { \
    const GpPointF points[] = {__VA_ARGS__}; \
    stroke(g,color,weight,points,ARRAYSIZE(points)); \
} while (0)

static BOOL makeBackground(void) {
    int w = px(WIDTH), h = px(HEIGHT);
    BITMAPINFO info = { .bmiHeader = {
        .biSize = sizeof(BITMAPINFOHEADER), .biWidth = w, .biHeight = -h,
        .biPlanes = 1, .biBitCount = 32, .biCompression = BI_RGB
    }};
    uint32_t *pixels = NULL;
    ui.background = CreateCompatibleDC(NULL);
    ui.bitmap = CreateDIBSection(ui.background, &info, DIB_RGB_COLORS, (void **)&pixels, NULL, 0);
    if (!ui.background || !ui.bitmap) return FALSE;
    ui.oldBitmap = SelectObject(ui.background, ui.bitmap);

    // Cache the gradient at display resolution, with dithering to prevent bands.
    uint32_t rng=471;
    for (int y=0; y<h; ++y) {
        float v=(float)y/h;
        for (int x=0; x<w; ++x) {
            float u=(float)x/w;
            float d=(u-1)*(u-1)+v*2.1f;
            float blue=1/(1+2.5f*d);
            float r=244-70*blue, g=249-29*blue, b=255;
            rng=1664525*rng+1013904223;
            float dither=(rng>>24)/256.f;
            pixels[y*w+x]=((unsigned)(r+dither)<<16)|((unsigned)(g+dither)<<8)|(unsigned)(b+dither);
        }
    }
    return TRUE;
}

static int footerTop(void) {
    if (ui.finished) return FOLD;
    return (ui.expanded ? HEIGHT : FOLD)-FOOTER;
}

static void drawWindow(HDC dc) {
    BitBlt(dc,0,0,px(WIDTH),px(HEIGHT),ui.background,0,0,SRCCOPY);
    DrawIconEx(dc,px(24),px(44),ui.icon,px(68),px(68),0,NULL,DI_NORMAL);
    if (ui.progress) {
        label(dc,area(106,48,414,37),ui.busy,ui.heading,foreground,DT_LEFT);
        label(dc,area(106,85,414,27),ui.version,ui.normal,secondary,DT_LEFT);
        GpGraphics *g=graphics(dc);
        panel(g,28,BAR_Y,422,5,2,0x28334958,0);
        panel(g,28,BAR_Y,422.f*ui.percent/100,5,2,0xff0067bd,0);
        GdipDeleteGraphics(g);
        WCHAR number[12];
        wsprintfW(number,L"%d%%",ui.percent);
        label(dc,area(452,BAR_Y-11,56,26),number,ui.normal,foreground,DT_RIGHT);
        return;
    }
    int y=footerTop();
    fill(dc,area(0,y,WIDTH,FOOTER),footer);
    fill(dc,area(0,y,WIDTH,1),RGB(208,218,231));
    if (!ui.finished && ui.expanded && ui.path) {
        BOOL fixed=(GetWindowLongPtrW(ui.path,GWL_STYLE)&ES_READONLY)!=0;
        GpGraphics *g=graphics(dc);
        panel(g,28.5f,164.5f,fixed?479:389,33,4,
            0xffffffff,0xffc3d0dd);
        GdipDeleteGraphics(g);
        BOOL field=GetFocus()==ui.path;
        fill(dc,area(31,field?196:197,fixed?474:384,field?2:1),
             field ? RGB(0,103,189) : RGB(133,147,165));
    }
}

static void drawControl(HWND window, HDC dc, const Slot *slot) {
    RECT bounds;
    GetClientRect(window,&bounds);
    POINT origin={0,0};
    MapWindowPoints(window,ui.page,&origin,1);
    BOOL hot = ui.hover==window && IsWindowEnabled(window);
    BOOL focus = GetFocus()==window && !(SendMessageW(window,WM_QUERYUISTATE,0,0)&UISF_HIDEFOCUS);
    WCHAR text[1024];
    GetWindowTextW(window,text,ARRAYSIZE(text));
    if (slot->y>=HEIGHT-FOOTER) fill(dc,bounds,footer);
    else BitBlt(dc,0,0,bounds.right,bounds.bottom,ui.background,origin.x,origin.y,SRCCOPY);
    switch (slot->kind) {
    case TITLE:
        label(dc,bounds,text,ui.heading,foreground,DT_LEFT);
        break;
    case SUBTITLE:
        label(dc,bounds,text,ui.normal,secondary,DT_LEFT);
        break;
    case DESCRIPTION:
        label(dc,bounds,text,ui.normal,foreground,DT_LEFT);
        break;
    case FIELD:
        fill(dc,bounds,fieldColor);
        label(dc,bounds,text,ui.normal,foreground,DT_PATH_ELLIPSIS);
        break;
    case PRIMARY: {
        BOOL down = SendMessageW(window,BM_GETSTATE,0,0)&BST_PUSHED;
        ARGB color = down?0xff0e5189:hot?0xff1972bc:0xff0067bc;
        GpGraphics *g=graphics(dc);
        panel(g,0,0,slot->w,slot->h,4,color,0);
        GdipDeleteGraphics(g);
        label(dc,bounds,text,ui.button,RGB(255,255,255),DT_CENTER);
        break;
    }
    case OPTION: {
        BOOL checked=SendMessageW(window,BM_GETCHECK,0,0)==BST_CHECKED;
        float x=1,y=slot->h*.5f-8;
        GpGraphics *g=graphics(dc);
        panel(g,x,y,16,16,3,checked?tickFill:0,hot?focusColor:checked?tickFill:tickEdge);
        if (checked) STROKE(g,tick,1.75f,{x+3.8f,y+8},{x+7,y+11},{x+12.4f,y+5.1f});
        GdipDeleteGraphics(g);
        bounds.left=(LONG)(x*ui.dpi/96)+px(24);
        label(dc,bounds,text,ui.normal,foreground,DT_LEFT);
        break;
    }
    case BROWSE: {
        ARGB color=hot?0xfff3f7fb:0xffffffff;
        GpGraphics *g=graphics(dc);
        panel(g,.5f,.5f,slot->w-1,slot->h-1,4,color,0xffc8d4df);
        GdipDeleteGraphics(g);
        label(dc,bounds,text,ui.normal,foreground,DT_CENTER);
        break;
    }
    case LICENSE_LINK:
    case RESET_LINK:
        label(dc,bounds,text,ui.normal,hot?foreground:accent,slot->kind==LICENSE_LINK?DT_LEFT:DT_RIGHT);
        break;
    case DISCLOSURE: {
        bounds.right -= px(20);
        label(dc,bounds,text,ui.normal,hot?foreground:secondary,DT_RIGHT);
        GpGraphics *g=graphics(dc);
        float x=slot->w-7, y=slot->h*.5f, h=ui.expanded?2:-2;
        STROKE(g,0xff48586b,1.3f,{x-4,y+h},{x,y-h},{x+4,y+h});
        GdipDeleteGraphics(g);
        break;
    }
    case MIN_BTN:
    case CLOSE_BTN: {
        if(hot) fill(dc,bounds,slot->kind==CLOSE_BTN?RGB(199,39,52):RGB(178,208,237));
        ARGB color=!IsWindowEnabled(window)?0x80899ab3:hot&&slot->kind==CLOSE_BTN?0xffffffff:0xff18293a;
        GpGraphics *g=graphics(dc);
        float x=slot->w*.5f,y=slot->h*.5f;
        if (slot->kind==MIN_BTN) STROKE(g,color,1.1f,{x-5,y},{x+5,y});
        else {
            STROKE(g,color,1.1f,{x-4.6f,y-4.6f},{x+4.6f,y+4.6f});
            STROKE(g,color,1.1f,{x+4.6f,y-4.6f},{x-4.6f,y+4.6f});
        }
        GdipDeleteGraphics(g);
        break;
    }
    }
    if (focus && slot->kind!=FIELD) {
        GpGraphics *g=graphics(dc);
        panel(g,2,2,slot->w-4,slot->h-4,3,0,slot->kind==PRIMARY?0xffffffff:focusColor);
        GdipDeleteGraphics(g);
    }
}

static LRESULT CALLBACK controlProc(HWND window, UINT message, WPARAM w, LPARAM l, UINT_PTR id, DWORD_PTR data) {
    const Slot *slot = (const Slot *)data;
    if (slot->kind == FIELD) {
        if (message == WM_NCDESTROY) RemoveWindowSubclass(window,controlProc,id);
        if ((message!=WM_PAINT && message!=WM_PRINTCLIENT) || GetFocus()==window)
            return DefSubclassProc(window, message, w, l);
    }
    switch (message) {
    case WM_PAINT:
    case WM_PRINTCLIENT: {
        PAINTSTRUCT ps;
        HDC dc = message==WM_PAINT ? BeginPaint(window,&ps) : (HDC)w;
        int saved = SaveDC(dc);
        drawControl(window, dc, slot);
        RestoreDC(dc, saved);
        if (message==WM_PAINT) EndPaint(window,&ps);
        return 0;
    }
    case WM_ERASEBKGND: return 1;
    case WM_MOUSEMOVE:
        if (ui.hover != window) {
            ui.hover = window;
            TRACKMOUSEEVENT track = {sizeof(track),TME_LEAVE,window,0};
            TrackMouseEvent(&track);
            InvalidateRect(window, NULL, FALSE);
        }
        break;
    case WM_MOUSELEAVE:
        if (ui.hover == window) ui.hover = NULL;
        InvalidateRect(window, NULL, FALSE);
        break;
    case WM_SETCURSOR:
        if (slot->kind != TITLE && slot->kind != SUBTITLE && slot->kind != DESCRIPTION) {
            SetCursor(LoadCursorW(NULL,IDC_HAND));
            return TRUE;
        }
        break;
    case WM_SETTEXT:
    case WM_ENABLE:
    case BM_SETCHECK:
    case BM_SETSTATE:
    case WM_SETFOCUS:
    case WM_KILLFOCUS:
    case WM_UPDATEUISTATE: {
        LRESULT result = DefSubclassProc(window, message, w, l);
        InvalidateRect(window, NULL, FALSE);
        return result;
    }
    case WM_NCDESTROY:
        RemoveWindowSubclass(window, controlProc, id);
        break;
    }
    return DefSubclassProc(window, message, w, l);
}

static void resize(BOOL center) {
    RECT old;
    GetWindowRect(ui.shell, &old);
    MONITORINFO monitor = {.cbSize = sizeof(monitor)};
    GetMonitorInfoW(MonitorFromWindow(ui.shell,MONITOR_DEFAULTTONEAREST), &monitor);
    RECT work = monitor.rcWork;
    int width = px(WIDTH), height = px(ui.finished ? FOLD+FOOTER : ui.expanded ? HEIGHT : FOLD);
    int x = center ? (work.left+work.right-width)/2 : old.left;
    int y = center ? (work.top+work.bottom-height)/2 : old.top;
    SetWindowPos(ui.shell, NULL, max(work.left, min(x,work.right-width)), max(work.top, min(y,work.bottom-height)),
        width, height, SWP_NOZORDER | SWP_NOACTIVATE | SWP_FRAMECHANGED);
    SetWindowPos(ui.page, HWND_BOTTOM, 0, 0, width, height, SWP_NOACTIVATE);
}

static void place(HWND window, const WCHAR *name) {
    for (size_t i=0; i<ARRAYSIZE(slots); ++i) {
        const Slot *slot = &slots[i];
        if (wcscmp(slot->name,name)) continue;
        LONG_PTR style = GetWindowLongPtrW(window, GWL_EXSTYLE);
        SetWindowLongPtrW(window, GWL_EXSTYLE, style & ~(WS_EX_CLIENTEDGE | WS_EX_WINDOWEDGE | WS_EX_TRANSPARENT));
        SetWindowSubclass(window, controlProc, 1, (DWORD_PTR)slot);
        if (slot->kind == FIELD) {
            ui.path = window;
            SendMessageW(window, EM_LIMITTEXT, 520, 0);
        } else if (slot->kind == DISCLOSURE) ui.options = window;
        SendMessageW(window, WM_SETFONT, (WPARAM)ui.normal, FALSE);
        int y=slot->y;
        if (y>=HEIGHT-FOOTER) y=footerTop()+18;
        if (slot->kind==LICENSE_LINK) ui.license=window;
        SetWindowPos(window, GetParent(window)==ui.shell ? HWND_TOP : NULL,
            px(slot->x), px(y), px(slot->w), px(slot->h), SWP_FRAMECHANGED | SWP_NOACTIVATE |
            SWP_SHOWWINDOW | (GetParent(window)==ui.shell ? 0 : SWP_NOZORDER));
        return;
    }
}

static LRESULT CALLBACK pageProc(HWND window, UINT message, WPARAM w, LPARAM l, UINT_PTR id, DWORD_PTR data) {
    (void)data;
    switch (message) {
    case WM_TIMER:
        if (w == REFRESH && ui.progress) {
            int limit = (int)SendMessageW(ui.progress, PBM_GETRANGE, FALSE, 0);
            int pos = (int)SendMessageW(ui.progress, PBM_GETPOS, 0, 0);
            int percent = limit > 0 ? min(100,MulDiv(pos,100,limit)) : 0;
            if (ui.percent != percent) {
                ui.percent = percent;
                RECT bar = area(12,BAR_Y-14,WIDTH-24,62);
                InvalidateRect(window, &bar, FALSE);
            }
            return 0;
        }
        break;
    case WM_ERASEBKGND: return 1;
    case WM_PAINT:
    case WM_PRINTCLIENT: {
        PAINTSTRUCT ps;
        HDC dc = message==WM_PAINT ? BeginPaint(window,&ps) : (HDC)w;
        int saved = SaveDC(dc);
        drawWindow(dc);
        RestoreDC(dc, saved);
        if (message==WM_PAINT) EndPaint(window,&ps);
        return 0;
    }
    case WM_LBUTTONDOWN:
        if (HIWORD(l)<px(50)) SendMessageW(ui.shell,WM_NCLBUTTONDOWN,HTCAPTION,GetMessagePos());
        return 0;
    case WM_COMMAND:
        if ((HWND)l==ui.path && (HIWORD(w)==EN_SETFOCUS || HIWORD(w)==EN_KILLFOCUS)) {
            InvalidateRect(window, NULL, FALSE);
            InvalidateRect(ui.path, NULL, FALSE);
        }
        break;
    case WM_CTLCOLOREDIT:
    case WM_CTLCOLORSTATIC:
        if ((HWND)l == ui.path) {
            SetTextColor((HDC)w, foreground);
            SetBkColor((HDC)w,fieldColor);
            return (LRESULT)ui.field;
        }
        break;
    case WM_NCDESTROY:
        KillTimer(window,REFRESH);
        RemoveWindowSubclass(window,pageProc,id);
        break;
    }
    return DefSubclassProc(window, message, w, l);
}

static LRESULT CALLBACK shellProc(HWND window, UINT message, WPARAM w, LPARAM l, UINT_PTR id, DWORD_PTR data) {
    (void)data;
    switch (message) {
    case WM_COMMAND:
        if (LOWORD(w)==MINIMIZE && (HWND)l==ui.minimize) {
            ShowWindow(window,SW_MINIMIZE);
            return 0;
        }
        if (ui.finished && LOWORD(w)==IDCANCEL) {
            PostMessageW(window, WM_COMMAND, IDOK, (LPARAM)GetDlgItem(window,IDOK));
            return 0;
        }
        break;
    case WM_ERASEBKGND:
        BitBlt((HDC)w,0,0,px(WIDTH),px(HEIGHT),ui.background,0,0,SRCCOPY);
        return 1;
    case WM_NCDESTROY:
        RemoveWindowSubclass(window, shellProc, id);
        SelectObject(ui.background,ui.oldBitmap);
        DeleteDC(ui.background);
        DeleteObject(ui.bitmap);
        DeleteObject(ui.normal);
        DestroyIcon(ui.icon);
        DeleteObject(ui.heading);
        DeleteObject(ui.button);
        DeleteObject(ui.field);
        GdiplusShutdown(ui.graphics);
        break;
    }
    return DefSubclassProc(window, message, w, l);
}

static BOOL createShell(HWND shell) {
    ui.shell = shell;
    HDC dc = GetDC(shell);
    ui.dpi = GetDeviceCaps(dc, LOGPIXELSY);
    ReleaseDC(shell,dc);
    MONITORINFO areaInfo = {.cbSize=sizeof(areaInfo)};
    GetMonitorInfoW(MonitorFromWindow(shell,MONITOR_DEFAULTTONEAREST), &areaInfo);
    RECT work = areaInfo.rcWork;
    ui.dpi = min(ui.dpi, min((work.right-work.left)*96/WIDTH, (work.bottom-work.top)*96/HEIGHT));
    GdiplusStartupInput init={.GdiplusVersion=1};
    if (GdiplusStartup(&ui.graphics,&init,NULL)!=Ok) return FALSE;
    // NSIS embeds MUI_ICON as resource group 103. Request the larger image
    // first instead of stretching the window caption icon at fractional DPI.
    LoadIconWithScaleDown(GetModuleHandleW(NULL),MAKEINTRESOURCEW(103),px(68),px(68),&ui.icon);
    if (!ui.icon) ui.icon = CopyIcon((HICON)SendMessageW(shell,WM_GETICON,ICON_BIG,0));
    if (!makeBackground()) {
        if (ui.icon) DestroyIcon(ui.icon);
        if (ui.background) DeleteDC(ui.background);
        if (ui.bitmap) DeleteObject(ui.bitmap);
        GdiplusShutdown(ui.graphics);
        return FALSE;
    }
    const WCHAR *face = L"Segoe UI";
    ui.normal = font(14,FW_NORMAL,face);
    ui.heading = font(23,FW_SEMIBOLD,face);
    ui.button = font(14,FW_SEMIBOLD,face);
    ui.field = CreateSolidBrush(fieldColor);
    SetWindowSubclass(shell,shellProc,1,0);
    LONG_PTR style = GetWindowLongPtrW(shell, GWL_STYLE);
    SetWindowLongPtrW(shell, GWL_STYLE, (style & ~(WS_CAPTION | WS_THICKFRAME | DS_MODALFRAME))
        | WS_MINIMIZEBOX | WS_SYSMENU | WS_CLIPCHILDREN);
    SetWindowLongPtrW(shell, GWL_EXSTYLE, GetWindowLongPtrW(shell,GWL_EXSTYLE) & ~WS_EX_DLGMODALFRAME);
    ui.minimize = CreateWindowW(L"BUTTON",L"Minimize",WS_CHILD | WS_VISIBLE,
        0,0,0,0,shell,(HMENU)MINIMIZE,GetModuleHandleW(NULL),NULL);
    return TRUE;
}

// The shell supplies its own localized captions even on an English NSIS page.
// Only change labels on this picker, leaving folder names and paths intact.
static int CALLBACK initFolderPicker(HWND dialog, UINT message, LPARAM param, LPARAM initial) {
    (void)param;
    if (message==BFFM_INITIALIZED) {
        SetWindowTextW(dialog,L"Browse for Folder");
        SetDlgItemTextW(dialog,IDOK,L"OK");
        SetDlgItemTextW(dialog,IDCANCEL,L"Cancel");
        // New Folder in the Windows shell's BIF_NEWDIALOGSTYLE template.
        SetDlgItemTextW(dialog,14150,L"&New folder");
        if (*(const WCHAR *)initial) SendMessageW(dialog,BFFM_SETSELECTIONW,TRUE,initial);
    }
    return 0;
}

ENTRY(Browse) {
    (void)variables;
    (void)extra;
    WCHAR *path=(*stack)->value;
    WCHAR selected[MAX_PATH];
    BROWSEINFOW picker={.hwndOwner=parent,.lpszTitle=L"Install location",
        .ulFlags=BIF_RETURNONLYFSDIRS | BIF_NEWDIALOGSTYLE,
        .lpfn=initFolderPicker,.lParam=(LPARAM)path};
    if (FAILED(OleInitialize(NULL))) {
        path[0]=0;
        return;
    }
    PIDLIST_ABSOLUTE folder=SHBrowseForFolderW(&picker);
    if (folder && SHGetPathFromIDListW(folder,selected))
        lstrcpynW(path,selected,capacity);
    else
        path[0]=0;
    CoTaskMemFree(folder);
    OleUninitialize();
}

// Called for the single options screen, the NSIS file copy page and the
// completion screen. The stock progress control remains the source of truth.
ENTRY(Page) {
    UNUSED_PARAMETERS();
    ui.page = popWindow(stack);
    WCHAR stage[16];
    pop(stack,stage,ARRAYSIZE(stage));
    pop(stack,ui.version,ARRAYSIZE(ui.version));
    lstrcpynW(ui.busy, (*stack)->value, ARRAYSIZE(ui.busy));
    lstrcpyW((*stack)->value, L"0");
    ui.finished = !wcscmp(stage,L"finish");
    ui.progress = !wcscmp(stage,L"progress") ? GetDlgItem(ui.page,1004) : NULL;
    ui.expanded = !ui.progress && !ui.finished;
    ui.options = ui.path = ui.hover = ui.license = NULL;
    BOOL first = !ui.shell;
    if (!IsWindow(ui.page) || (first && !createShell(parent))) return;
    for (HWND child=GetWindow(parent,GW_CHILD); child; child=GetWindow(child,GW_HWNDNEXT)) {
        if (child!=ui.page && child!=ui.minimize && child!=GetDlgItem(parent,IDCANCEL) &&
            child!=GetDlgItem(parent,IDOK)) ShowWindow(child,SW_HIDE);
    }
    if (ui.progress) {
        SetWindowTextW(parent, ui.busy);
        for (HWND child=GetWindow(ui.page,GW_CHILD); child; child=GetWindow(child,GW_HWNDNEXT))
            ShowWindow(child, SW_HIDE);
        SetTimer(ui.page,REFRESH,80,NULL);
    }
    SetWindowLongPtrW(ui.page,GWL_STYLE,GetWindowLongPtrW(ui.page,GWL_STYLE) | WS_CLIPSIBLINGS | WS_CLIPCHILDREN);
    SetWindowSubclass(ui.page,pageProc,1,0);
    resize(first);
    place(ui.minimize,L"min");
    place(GetDlgItem(parent,IDCANCEL),L"close");
    if (ui.finished) EnableWindow(GetDlgItem(parent,IDCANCEL), TRUE);
    if (ui.progress) ShowWindow(GetDlgItem(parent,IDOK),SW_HIDE);
    else place(GetDlgItem(parent,IDOK),L"primary");
    SendMessageW(parent,WM_CHANGEUISTATE,MAKEWPARAM(UIS_SET,UISF_HIDEFOCUS),0);
    InvalidateRect(parent,NULL,TRUE);
    lstrcpyW((*stack)->value, L"1");
}

ENTRY(Place) {
    UNUSED_PARAMETERS();
    (void)parent;
    HWND window = popWindow(stack);
    WCHAR name[32];
    pop(stack,name,ARRAYSIZE(name));
    if (ui.bitmap) place(window,name);
}

ENTRY(Toggle) {
    UNUSED_PARAMETERS();
    (void)parent;
    (void)stack;
    ui.expanded = !ui.expanded;
    for (HWND child=GetWindow(ui.page,GW_CHILD); child; child=GetWindow(child,GW_HWNDNEXT)) {
        RECT r;
        GetWindowRect(child,&r);
        MapWindowPoints(NULL,ui.page,(POINT *)&r,2);
        if (r.top >= px(124) && child!=ui.options && child!=ui.license) ShowWindow(child, ui.expanded ? SW_SHOWNA : SW_HIDE);
    }
    resize(FALSE);
    place(ui.license,L"license");
    place(ui.options,L"options");
    place(GetDlgItem(ui.shell,IDOK),L"primary");
    InvalidateRect(ui.page,NULL,FALSE);
    InvalidateRect(ui.options,NULL,FALSE);
}
