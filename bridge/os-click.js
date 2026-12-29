// gdid 목록만 Windows 실제 마우스. 커서는 하나라 클릭을 전역으로 직렬화한다.
import { execFile } from 'node:child_process'
import { readPage } from './page-read.js'
import { revealHandle } from './reveal.js'

let chain = Promise.resolve()

export function withOsClick(fn) {
  const run = chain.then(fn, fn)
  chain = run.then(() => {}, () => {})
  return run
}

/** CSS 좌표를 페이지가 실제로 그려진 화면 영역으로 옮긴다. */
export function viewClickPoint(view, cssW, cssH, cssX, cssY) {
  if (!view || !(cssW > 0) || !(cssH > 0) || !(view.width > 0) || !(view.height > 0)) return null
  return {
    x: view.left + cssX * view.width / cssW,
    y: view.top + cssY * view.height / cssH,
  }
}

const PS = `
$ErrorActionPreference = 'Stop'
Add-Type @"
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
public class OsClick {
  public delegate bool EnumProc(IntPtr hWnd, IntPtr lParam);
  [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc cb, IntPtr lp);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint pid);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr hWnd);
  [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr hWnd, out RECT r);
  [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr hWnd);
  [DllImport("user32.dll")] static extern bool BringWindowToTop(IntPtr hWnd);
  [DllImport("user32.dll")] static extern bool ShowWindow(IntPtr hWnd, int cmd);
  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] static extern bool GetCursorPos(out POINT p);
  [DllImport("user32.dll")] static extern void mouse_event(uint flags, uint dx, uint dy, uint data, UIntPtr extra);
  [DllImport("user32.dll")] static extern void keybd_event(byte vk, byte scan, uint flags, UIntPtr extra);
  [DllImport("user32.dll", SetLastError=true)] static extern uint SendInput(uint n, INPUT[] inputs, int size);
  [StructLayout(LayoutKind.Explicit, Size=40)]
  public struct INPUT {
    [FieldOffset(0)] public uint type;
    [FieldOffset(8)] public ushort vk;
    [FieldOffset(10)] public ushort scan;
    [FieldOffset(12)] public uint flags;
  }
  [StructLayout(LayoutKind.Sequential)] public struct POINT { public int X, Y; }
  [DllImport("user32.dll")] static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] static extern bool AttachThreadInput(uint a, uint b, bool f);
  [DllImport("kernel32.dll")] static extern uint GetCurrentThreadId();
  [DllImport("kernel32.dll")] static extern IntPtr CreateToolhelp32Snapshot(uint flags, uint pid);
  [DllImport("kernel32.dll")] static extern bool Process32First(IntPtr snap, ref PROCESSENTRY32 pe);
  [DllImport("kernel32.dll")] static extern bool Process32Next(IntPtr snap, ref PROCESSENTRY32 pe);
  [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr h);
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int L, T, R, B; }
  [StructLayout(LayoutKind.Sequential, CharSet=CharSet.Unicode)]
  public struct PROCESSENTRY32 {
    public uint dwSize, cntUsage, th32ProcessID;
    public IntPtr th32DefaultHeapID;
    public uint th32ModuleID, cntThreads, th32ParentProcessID;
    public int pcPriClassBase;
    public uint dwFlags;
    [MarshalAs(UnmanagedType.ByValTStr, SizeConst=260)] public string szExeFile;
  }
  static HashSet<uint> Tree(uint root) {
    var parent = new Dictionary<uint, uint>();
    var snap = CreateToolhelp32Snapshot(2, 0);
    var pe = new PROCESSENTRY32();
    pe.dwSize = (uint)Marshal.SizeOf(typeof(PROCESSENTRY32));
    if (snap != IntPtr.Zero && snap != new IntPtr(-1) && Process32First(snap, ref pe)) {
      do { parent[pe.th32ProcessID] = pe.th32ParentProcessID; } while (Process32Next(snap, ref pe));
    }
    if (snap != IntPtr.Zero && snap != new IntPtr(-1)) CloseHandle(snap);
    var set = new HashSet<uint>();
    set.Add(root);
    bool grew = true;
    while (grew) {
      grew = false;
      foreach (var kv in parent) {
        if (set.Contains(kv.Value) && set.Add(kv.Key)) grew = true;
      }
    }
    return set;
  }
  [DllImport("user32.dll")] static extern bool EnumChildWindows(IntPtr parent, EnumProc cb, IntPtr lp);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern int GetClassName(IntPtr hWnd, System.Text.StringBuilder name, int max);
  static IntPtr Find(uint root) {
    var pids = Tree(root);
    IntPtr best = IntPtr.Zero;
    int bestArea = 0;
    EnumWindows((h, lp) => {
      uint pid;
      GetWindowThreadProcessId(h, out pid);
      if (!pids.Contains(pid) || !IsWindowVisible(h)) return true;
      RECT r;
      if (!GetWindowRect(h, out r)) return true;
      int area = Math.Max(0, r.R - r.L) * Math.Max(0, r.B - r.T);
      if (area > bestArea) { bestArea = area; best = h; }
      return true;
    }, IntPtr.Zero);
    return best;
  }
  static IntPtr FindView(IntPtr parent) {
    IntPtr best = IntPtr.Zero;
    int bestArea = 0;
    EnumChildWindows(parent, (h, lp) => {
      if (!IsWindowVisible(h)) return true;
      var name = new System.Text.StringBuilder(128);
      GetClassName(h, name, 128);
      if (name.ToString() != "Chrome_RenderWidgetHostHWND") return true;
      RECT r;
      if (!GetWindowRect(h, out r)) return true;
      int area = Math.Max(0, r.R - r.L) * Math.Max(0, r.B - r.T);
      if (area > bestArea) { bestArea = area; best = h; }
      return true;
    }, IntPtr.Zero);
    return best;
  }
  public static string View(uint root) {
    SetProcessDPIAware();
    IntPtr h = Find(root);
    if (h == IntPtr.Zero) return "no-window";
    IntPtr view = FindView(h);
    if (view == IntPtr.Zero) return "no-view";
    RECT r;
    if (!GetWindowRect(view, out r)) return "no-view";
    int w = r.R - r.L, hgt = r.B - r.T;
    if (w < 1 || hgt < 1) return "no-view";
    return r.L + "," + r.T + "," + w + "," + hgt;
  }
  static void Front(IntPtr h) {
    var fg = GetForegroundWindow();
    uint fgPid, targetPid;
    uint fgTid = GetWindowThreadProcessId(fg, out fgPid);
    uint targetTid = GetWindowThreadProcessId(h, out targetPid);
    uint self = GetCurrentThreadId();
    AttachThreadInput(self, fgTid, true);
    AttachThreadInput(self, targetTid, true);
    ShowWindow(h, 9);
    BringWindowToTop(h);
    SetForegroundWindow(h);
    AttachThreadInput(self, fgTid, false);
    AttachThreadInput(self, targetTid, false);
  }
  public static string Run(uint root, int x, int y, int click, int holdMs, int steps) {
    SetProcessDPIAware();
    IntPtr h = Find(root);
    if (h == IntPtr.Zero) return "no-window";
    Front(h);
    System.Threading.Thread.Sleep(90);
    if (GetForegroundWindow() != h) {
      Front(h);
      System.Threading.Thread.Sleep(90);
    }
    if (click == 0) return GetForegroundWindow() == h ? "front" : "not-front";
    if (GetForegroundWindow() != h) return "not-front";
    POINT cur;
    if (!GetCursorPos(out cur)) { cur.X = x; cur.Y = y; }
    int n = steps < 4 ? 8 : steps;
    for (int i = 1; i <= n; i++) {
      SetCursorPos(cur.X + (x - cur.X) * i / n, cur.Y + (y - cur.Y) * i / n);
      System.Threading.Thread.Sleep(10 + (i % 8));
    }
    SetCursorPos(x, y);
    int hold = holdMs < 80 ? 80 : (holdMs > 180 ? 180 : holdMs);
    mouse_event(0x0002, 0, 0, 0, UIntPtr.Zero);
    System.Threading.Thread.Sleep(hold);
    mouse_event(0x0004, 0, 0, 0, UIntPtr.Zero);
    return "ok";
  }
  static void Uni(char ch) {
    var down = new INPUT();
    down.type = 1;
    down.scan = ch;
    down.flags = 4;
    var up = down;
    up.flags = 6;
    SendInput(1, new INPUT[] { down }, Marshal.SizeOf(typeof(INPUT)));
    System.Threading.Thread.Sleep(Rand.Next(25, 60));
    SendInput(1, new INPUT[] { up }, Marshal.SizeOf(typeof(INPUT)));
  }
  static Random Rand = new Random();
  static void Key(byte vk) {
    keybd_event(vk, 0, 0, UIntPtr.Zero);
    System.Threading.Thread.Sleep(20);
    keybd_event(vk, 0, 2, UIntPtr.Zero);
  }
  public static string TypeAddress(uint root, string url, int lo, int hi) {
    SetProcessDPIAware();
    IntPtr h = Find(root);
    if (h == IntPtr.Zero) return "no-window";
    for (int i = 0; i < 5 && GetForegroundWindow() != h; i++) {
      if (i > 0) Key(0x12);
      Front(h);
      System.Threading.Thread.Sleep(120);
    }
    if (GetForegroundWindow() != h) return "not-front";
    System.Threading.Thread.Sleep(200);
    keybd_event(0x11, 0, 0, UIntPtr.Zero);
    System.Threading.Thread.Sleep(20);
    Key(0x4C);
    System.Threading.Thread.Sleep(20);
    keybd_event(0x11, 0, 2, UIntPtr.Zero);
    System.Threading.Thread.Sleep(Rand.Next(250, 600));
    lo = Math.Max(30, lo);
    hi = Math.Max(lo + 1, hi);
    foreach (char ch in url ?? "") {
      if (GetForegroundWindow() != h) return "lost-front";
      Uni(ch);
      int gap = Rand.Next(lo, hi);
      if (ch == '.' || ch == '/' || ch == ' ' || ch == '?') gap += Rand.Next(lo, hi * 2);
      else if (Rand.Next(100) < 6) gap += Rand.Next(hi, hi * 3);
      System.Threading.Thread.Sleep(gap);
    }
    System.Threading.Thread.Sleep(Rand.Next(250, 700));
    if (GetForegroundWindow() != h) return "lost-front";
    Key(0x2E);
    System.Threading.Thread.Sleep(Rand.Next(80, 220));
    Key(0x0D);
    return "ok";
  }
}
"@
`

function runPs(command, timeout = 30000) {
  return new Promise((resolve, reject) => {
    execFile(
      'powershell.exe',
      ['-NoProfile', '-STA', '-Command', `${PS}\n${command}`],
      { windowsHide: true, timeout, encoding: 'utf8' },
      (err, stdout, stderr) => {
        if (err) reject(new Error(String(stderr || err.message || err).trim() || 'os-click'))
        else resolve(String(stdout || '').trim())
      },
    )
  })
}

export function clickHoldMs(rng = Math.random) {
  return 80 + Math.floor(rng() * 101)
}

export function clickPathSteps(rng = Math.random) {
  return 8 + Math.floor(rng() * 9)
}

function runClick(pid, x, y, click, holdMs, steps) {
  const n = (v) => Math.round(Number(v) || 0)
  return runPs(`[OsClick]::Run(${n(pid)}, ${n(x)}, ${n(y)}, ${click ? 1 : 0}, ${n(holdMs || 120)}, ${n(steps || 10)})`)
}

async function pageView(pid) {
  const raw = await runPs(`[OsClick]::View(${Math.round(Number(pid) || 0)})`).catch(() => '')
  const parts = String(raw).split(',').map(Number)
  if (parts.length !== 4 || parts.some((n) => !Number.isFinite(n))) return null
  return { left: parts[0], top: parts[1], width: parts[2], height: parts[3] }
}

/**
 * 대상 창을 앞으로 가져온 뒤 요소를 실제 마우스로 한 번 누른다.
 * 헤드리스·창 없음·앞으로 못 가져오면 false.
 */
export async function osClickHandle(page, handle, pid) {
  if (!pid || process.platform !== 'win32' || !handle) return false
  return withOsClick(async () => {
    const front = await runClick(pid, 0, 0, false).catch(() => '')
    if (front !== 'front') return false
    await page.bringToFront().catch(() => {})
    await revealHandle(page, handle, false)
    const box = await handle.boundingBox().catch(() => null)
    if (!box || box.width < 2 || box.height < 2) return false
    const vp = page.viewportSize() || await readPage(page, () => ({ width: innerWidth, height: innerHeight })).catch(() => null)
    const view = await pageView(pid)
    if (!vp || !view) return false
    const fx = 0.32 + Math.random() * 0.36
    const fy = 0.32 + Math.random() * 0.36
    const pt = viewClickPoint(view, vp.width, vp.height, box.x + box.width * fx, box.y + box.height * fy)
    if (!pt || pt.x < view.left || pt.y < view.top || pt.x > view.left + view.width || pt.y > view.top + view.height) return false
    const hit = await runClick(pid, pt.x, pt.y, true, clickHoldMs(), clickPathSteps()).catch(() => '')
    return hit === 'ok'
  })
}

/** Antibrow launch 결과에는 pid가 없어 브라우저 CDP에서 얻는다. */
export async function browserPid(context) {
  const browser = context?.browser?.()
  if (!browser) return 0
  let cdp
  try {
    cdp = await browser.newBrowserCDPSession()
    const info = await cdp.send('SystemInfo.getProcessInfo')
    return Number(info.processInfo?.find((p) => p.type === 'browser')?.id) || 0
  } catch {
    return 0
  } finally {
    await cdp?.detach().catch(() => {})
  }
}

/** 'ok' 또는 실패 이유. */
export async function osTypeAddress(pid, url, [lo, hi] = [90, 240]) {
  if (!pid) return 'no-pid'
  if (process.platform !== 'win32') return 'unsupported'
  if (!url) return 'no-url'
  return withOsClick(async () => {
    const safe = String(url).replace(/'/g, "''")
    const budget = 15000 + String(url).length * (hi * 1.6 + 80)
    return runPs(`[OsClick]::TypeAddress(${Math.round(Number(pid) || 0)}, '${safe}', ${Math.round(lo)}, ${Math.round(hi)})`, Math.round(budget))
      .catch((e) => `ps-error ${String(e?.message || e).slice(0, 80)}`)
  })
}

export async function osClickSelector(page, selector, pid) {
  if (!pid || process.platform !== 'win32') return false
  const loc = page.locator(selector).first()
  const handle = await loc.elementHandle({ timeout: 5000 }).catch(() => null)
  if (!handle) return false
  try {
    return await osClickHandle(page, handle, pid)
  } finally {
    await handle.dispose().catch(() => {})
  }
}
