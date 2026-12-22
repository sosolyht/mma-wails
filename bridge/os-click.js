// gdid 목록만 Windows 실제 마우스. 커서는 하나라 클릭을 전역으로 직렬화한다.
import { execFile } from 'node:child_process'

let chain = Promise.resolve()

export function withOsClick(fn) {
  const run = chain.then(fn, fn)
  chain = run.then(() => {}, () => {})
  return run
}

/** 창 DIP 좌표. bounds·viewport·box는 같은 CSS/DIP 단위. */
export function windowClickPoint(bounds, vp, box, fx = 0.5, fy = 0.5) {
  const chromeTop = Math.max(0, (bounds.height || 0) - (vp.height || 0))
  const chromeLeft = Math.max(0, ((bounds.width || 0) - (vp.width || 0)) / 2)
  return {
    x: chromeLeft + box.x + box.width * fx,
    y: chromeTop + box.y + box.height * fy,
    w: bounds.width,
    h: bounds.height,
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
  [DllImport("user32.dll")] static extern void mouse_event(uint flags, uint dx, uint dy, uint data, UIntPtr extra);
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
  public static string Run(uint root, int dipX, int dipY, int dipW, int dipH, int click) {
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
    RECT wr;
    GetWindowRect(h, out wr);
    int pw = wr.R - wr.L, ph = wr.B - wr.T;
    if (dipW < 1 || dipH < 1 || pw < 1 || ph < 1) return "bad-size";
    int x = wr.L + (int)Math.Round(dipX * (double)pw / dipW);
    int y = wr.T + (int)Math.Round(dipY * (double)ph / dipH);
    SetCursorPos(x, y);
    System.Threading.Thread.Sleep(50);
    mouse_event(0x0002, 0, 0, 0, UIntPtr.Zero);
    System.Threading.Thread.Sleep(45);
    mouse_event(0x0004, 0, 0, 0, UIntPtr.Zero);
    return "ok";
  }
}
"@
`

function runPs(pid, x, y, w, h, click) {
  const n = (v) => Math.round(Number(v) || 0)
  const cmd = `${PS}\n[OsClick]::Run(${n(pid)}, ${n(x)}, ${n(y)}, ${n(w)}, ${n(h)}, ${click ? 1 : 0})`
  return new Promise((resolve, reject) => {
    execFile(
      'powershell.exe',
      ['-NoProfile', '-STA', '-Command', cmd],
      { windowsHide: true, timeout: 12000, encoding: 'utf8' },
      (err, stdout, stderr) => {
        if (err) reject(new Error(String(stderr || err.message || err).trim() || 'os-click'))
        else resolve(String(stdout || '').trim())
      },
    )
  })
}

async function windowBounds(page) {
  const client = await page.context().newCDPSession(page)
  try {
    const { windowId } = await client.send('Browser.getWindowForTarget')
    const { bounds } = await client.send('Browser.getWindowBounds', { windowId })
    if (!bounds?.width || !bounds?.height) return null
    return bounds
  } finally {
    await client.detach().catch(() => {})
  }
}

/**
 * 대상 창을 앞으로 가져온 뒤 요소를 실제 마우스로 한 번 누른다.
 * 헤드리스·창 없음·앞으로 못 가져오면 false.
 */
export async function osClickSelector(page, selector, pid) {
  if (!pid || process.platform !== 'win32') return false
  return withOsClick(async () => {
    const front = await runPs(pid, 0, 0, 1, 1, false).catch(() => '')
    if (front !== 'front') return false
    await page.bringToFront().catch(() => {})
    const loc = page.locator(selector).first()
    await loc.scrollIntoViewIfNeeded({ timeout: 5000 }).catch(() => {})
    const box = await loc.boundingBox().catch(() => null)
    if (!box || box.width < 2 || box.height < 2) return false
    const vp = page.viewportSize() || await page.evaluate(() => ({ width: innerWidth, height: innerHeight })).catch(() => null)
    const bounds = await windowBounds(page).catch(() => null)
    if (!vp || !bounds) return false
    const fx = 0.32 + Math.random() * 0.36
    const fy = 0.32 + Math.random() * 0.36
    const pt = windowClickPoint(bounds, vp, box, fx, fy)
    const hit = await runPs(pid, pt.x, pt.y, pt.w, pt.h, true).catch(() => '')
    return hit === 'ok'
  })
}
