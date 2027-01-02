// Reads and controls Windows programs, one JSON request per line on stdin and one
// reply per line on stdout. Elements are found by name and a whole sequence of
// steps runs in one request, so the assistant does not have to look, think and
// act for each click.
//
// Built by tools/build-hands.js with the C# 5 compiler that ships with Windows.

using System;
using System.Collections;
using System.Collections.Generic;
using System.ComponentModel;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Web.Script.Serialization;
using System.Windows;
using System.Windows.Automation;
using Windows.Foundation;
using Windows.Media.Control;
using Forms = System.Windows.Forms;
using MediaSession = Windows.Media.Control.GlobalSystemMediaTransportControlsSession;

[assembly: System.Reflection.AssemblyTitle("Midnight APX")]
[assembly: System.Reflection.AssemblyCompany("RaiseTech")]
[assembly: System.Reflection.AssemblyProduct("Midnight APX")]

/// <summary>Something the assistant can read and react to.</summary>
class Problem : Exception {
  public Problem(string message) : base(message) { }
}

class Window {
  public IntPtr Handle;
  public string Title;
  public string Process;
  public uint Pid;
  // The window that really draws the content, when the app only shows a frame
  // (WhatsApp and other WinUI programs run their pages in a WebView2 window).
  public IntPtr Content;
}

class Item {
  public AutomationElement Element;
  public ControlType Type;
  public string Name;
  public string Value;
  public string Notes;
  public bool Hidden;
  public bool Disabled;
  public int Rank;
  public int Score;
}

static class Program {
  static readonly JavaScriptSerializer Json = new JavaScriptSerializer { MaxJsonLength = int.MaxValue };
  static readonly object Output = new object();
  static StreamWriter stdoutWriter;
  static volatile bool cancelled;
  static volatile string cancelReason;
  public static volatile bool GuardPasswords = true;

  public static void EmitEvent(string kind, Dictionary<string, object> data) {
    if (stdoutWriter == null) return;
    var payload = new Dictionary<string, object>(data);
    payload["event"] = kind;
    lock (Output) stdoutWriter.WriteLine(Json.Serialize(payload));
  }

  public static void Cancel(string reason) {
    cancelReason = reason;
    cancelled = true;
  }

  [MTAThread]
  static void Main() {
    // Without it, coordinates are wrong on monitors with other scales.
    try { Native.SetProcessDpiAwarenessContext(new IntPtr(-4)); } catch (EntryPointNotFoundException) { }
    var input = new StreamReader(Console.OpenStandardInput(), new UTF8Encoding(false));
    var output = stdoutWriter = new StreamWriter(Console.OpenStandardOutput(), new UTF8Encoding(false)) { AutoFlush = true };
    var queue = new Queue<Dictionary<string, object>>();
    var worker = new Thread(() => {
      for (;;) {
        Dictionary<string, object> request;
        lock (queue) {
          while (queue.Count == 0) Monitor.Wait(queue);
          request = queue.Dequeue();
        }
        if (request == null) return;
        cancelled = false;
        cancelReason = null;
        var reply = Answer(request);
        reply["id"] = request.ContainsKey("id") ? request["id"] : null;
        lock (Output) output.WriteLine(Json.Serialize(reply));
      }
    });
    worker.SetApartmentState(ApartmentState.MTA);
    worker.IsBackground = true;
    worker.Start();

    string line;
    while ((line = input.ReadLine()) != null) {
      if (line.Trim().Length == 0) continue;
      var request = Json.Deserialize<Dictionary<string, object>>(line);
      if (Args.Text(request, "command") == "cancel") {
        Cancel("Interrompido pelo usuário.");
        continue;
      }
      lock (queue) {
        queue.Enqueue(request);
        Monitor.Pulse(queue);
      }
    }
  }

  public static void CheckCancelled() {
    if (cancelled) throw new Problem(string.IsNullOrEmpty(cancelReason) ? "Interrompido pelo usuário." : cancelReason);
  }

  static Dictionary<string, object> Answer(Dictionary<string, object> request) {
    try {
      return new Dictionary<string, object> { { "ok", true }, { "value", Run(request) } };
    } catch (Exception err) {
      var message = err is Problem ? err.Message : "Falha ao controlar o programa: " + err.Message;
      return new Dictionary<string, object> { { "ok", false }, { "error", message } };
    }
  }

  static object Run(Dictionary<string, object> request) {
    switch (Args.Text(request, "command")) {
      case "windows":
        return Desktop.Describe();
      case "apps":
        return Apps.All().Select(app => app.Key).ToArray();
      case "read":
        return Reader.Read(Desktop.Find(Args.Text(request, "app")), Args.Text(request, "find"), Args.Number(request, "max", 150), true);
      case "do":
        return new Routine(Args.Text(request, "app")).Run(Args.List(request, "steps"));
      case "activate":
        Desktop.Activate(Desktop.Find(Args.Text(request, "app")));
        return "Na frente.";
      case "title":
        return Desktop.Find(Args.Text(request, "app")).Title;
      case "area":
        var rect = Native.AreaOf(Desktop.Find(Args.Text(request, "app")).Handle);
        return new Dictionary<string, object> { { "left", rect.Left }, { "top", rect.Top }, { "width", rect.Right - rect.Left }, { "height", rect.Bottom - rect.Top } };
      case "volume":
        return Audio.Volume(request);
      case "media":
        return Media.Run(Args.Text(request, "want"));
      case "lock":
        Native.LockWorkStation();
        return "Bloqueado.";
      case "foreground":
        return Desktop.ForegroundInfo();
      case "has_password":
        return Reader.HasPassword(Desktop.Find(Args.Text(request, "app")));
      case "capture":
        return ScreenShot.Capture(request);
      case "click_at":
        return ScreenShot.ClickAt(request);
      case "config":
        if (request.ContainsKey("guardPasswords")) GuardPasswords = Args.Flag(request, "guardPasswords");
        return new Dictionary<string, object> { { "guardPasswords", GuardPasswords } };
    }
    throw new Problem("Comando desconhecido.");
  }
}

static class Args {
  public static string Text(Dictionary<string, object> from, string name) {
    object value;
    if (!from.TryGetValue(name, out value) || value == null) return null;
    return Convert.ToString(value, CultureInfo.InvariantCulture);
  }

  public static int Number(Dictionary<string, object> from, string name, int fallback) {
    double value;
    return double.TryParse(Text(from, name), NumberStyles.Float, CultureInfo.InvariantCulture, out value) ? (int)value : fallback;
  }

  public static bool Flag(Dictionary<string, object> from, string name) {
    return string.Equals(Text(from, name), "true", StringComparison.OrdinalIgnoreCase);
  }

  public static List<Dictionary<string, object>> List(Dictionary<string, object> from, string name) {
    object value;
    var list = from.TryGetValue(name, out value) ? value as ArrayList : null;
    if (list == null || list.Count == 0) throw new Problem("Faltam os passos.");
    return list.Cast<object>().Select(step => {
      var parsed = step as Dictionary<string, object>;
      if (parsed == null) throw new Problem("Cada passo precisa ser um objeto.");
      return parsed;
    }).ToList();
  }

  // "1.776" and "1776" are the same number.
  static readonly Regex Thousands = new Regex(@"(?<=\d)[.,\u00A0\u202F](?=\d{3}(\D|$))");

  /// <summary>Lower case, without accents, punctuation or repeated spaces.</summary>
  public static string Plain(string text) {
    var result = new StringBuilder();
    foreach (var letter in Thousands.Replace(text ?? "", "").Normalize(NormalizationForm.FormD)) {
      if (CharUnicodeInfo.GetUnicodeCategory(letter) == UnicodeCategory.NonSpacingMark) continue;
      if (char.IsLetterOrDigit(letter) || "+-=%#$&/*".IndexOf(letter) >= 0) result.Append(char.ToLowerInvariant(letter));
      else if (result.Length > 0 && result[result.Length - 1] != ' ') result.Append(' ');
    }
    return result.ToString().Trim();
  }

  // Windows names its own programs in the language of the system, not the one spoken.
  static readonly string[][] Same = {
    new[] { "calculadora", "calculator" },
    new[] { "bloco de notas", "notepad" },
    new[] { "relogio", "clock" },
    new[] { "camera", "camara" },
    new[] { "configuracoes", "settings", "definicoes" },
    new[] { "explorador de arquivos", "file explorer", "explorador de ficheiros" },
    new[] { "ferramenta de captura", "snipping tool" },
    new[] { "gerenciador de tarefas", "task manager", "gestor de tarefas" },
    new[] { "painel de controle", "control panel", "painel de controlo" },
    new[] { "prompt de comando", "command prompt", "linha de comandos" },
    new[] { "gravador de som", "sound recorder", "gravador de voz", "voice recorder" },
    new[] { "fotos", "photos", "fotografias" },
    new[] { "calendario", "calendar" },
    new[] { "clima", "weather", "meteorologia" },
    new[] { "mapas", "maps" },
    new[] { "email", "mail", "correio" },
    new[] { "notas autoadesivas", "sticky notes" },
  };

  /// <summary>The name asked for, then what the same program is called in other languages.</summary>
  public static List<string> Names(string wanted) {
    var plain = Plain(wanted);
    var names = new List<string> { wanted };
    foreach (var group in Same) {
      if (group.Contains(plain)) names.AddRange(group.Where(name => name != plain));
    }
    return names;
  }

  public static string Clip(string text, int max) {
    text = string.Join(" ", (text ?? "").Split((char[])null, StringSplitOptions.RemoveEmptyEntries));
    return text.Length > max ? text.Substring(0, max - 1) + "…" : text;
  }

  /// <summary>How well a name answers to what was asked: 100 is the same, 0 is unrelated.</summary>
  public static int Match(string name, string wanted) {
    name = Plain(name);
    wanted = Plain(wanted);
    if (name.Length == 0 || wanted.Length == 0) return 0;
    if (name == wanted) return 100;
    if (name.StartsWith(wanted + " ")) return 80;
    if ((" " + name + " ").Contains(" " + wanted + " ")) return 60;
    var words = wanted.Split(' ');
    var parts = name.Split(' ');
    if (words.Length > 1 && words.All(word => parts.Contains(word))) return 45;
    if (wanted.Length > 2 && name.Contains(wanted)) return 40;
    return 0;
  }
}

// ---- Windows ----

static class Desktop {
  static readonly HashSet<string> Ignored = new HashSet<string> { "Program Manager", "Midnight APX", "Windows Input Experience", "PopupHost" };
  // The taskbar and the desktop belong to the same process as the folders.
  static readonly HashSet<string> Shell = new HashSet<string> { "Shell_TrayWnd", "Shell_SecondaryTrayWnd", "Progman", "WorkerW" };

  static bool Shown(IntPtr handle) {
    if (!Native.IsWindowVisible(handle)) return false;
    int cloaked;
    return Native.DwmGetWindowAttribute(handle, 14, out cloaked, 4) != 0 || cloaked == 0;
  }

  static string ProcessName(uint pid) {
    try { return Process.GetProcessById((int)pid).ProcessName; } catch (ArgumentException) { return ""; }
  }

  // Store apps live inside a frame that belongs to another process.
  static uint RealPid(IntPtr handle, uint pid) {
    if (Native.ClassOf(handle) != "ApplicationFrameWindow") return pid;
    var found = pid;
    Native.EnumChildWindows(handle, (child, _) => {
      uint owner;
      Native.GetWindowThreadProcessId(child, out owner);
      if (owner == pid) return true;
      found = owner;
      return false;
    }, IntPtr.Zero);
    return found;
  }

  // WinUI 3 apps (WhatsApp, Phone Link) are a frame whose content lives in a
  // separate msedgewebview2 window, usually with the unread count in its title.
  static bool IsWebView(IntPtr handle) {
    if (Native.ClassOf(handle) != "Chrome_WidgetWin_1") return false;
    uint pid;
    Native.GetWindowThreadProcessId(handle, out pid);
    return ProcessName(pid).Equals("msedgewebview2", StringComparison.OrdinalIgnoreCase);
  }

  static string BareTitle(string title) {
    return Regex.Replace(title ?? "", @"^\(\d+\)\s*", "");
  }

  static bool SameTitle(string first, string second) {
    var a = Args.Plain(BareTitle(first));
    var b = Args.Plain(BareTitle(second));
    return a.Length > 0 && b.Length > 0 && (a == b || a.StartsWith(b + " ") || b.StartsWith(a + " "));
  }

  static bool BigEnough(IntPtr handle) {
    var area = Native.AreaOf(handle);
    return area.Right - area.Left >= 200 && area.Bottom - area.Top >= 120;
  }

  /// <summary>The WebView2 window of a WinUI program, found again after it reopens.</summary>
  public static IntPtr ContentOf(Window window) {
    if (window.Content != IntPtr.Zero && Native.IsWindow(window.Content)) return window.Content;
    window.Content = IntPtr.Zero;
    if (window.Handle == IntPtr.Zero || Native.ClassOf(window.Handle) != "WinUIDesktopWin32WindowClass") return IntPtr.Zero;
    var title = window.Title;
    if (string.IsNullOrEmpty(title)) title = Native.TitleOf(window.Handle);
    IntPtr found = IntPtr.Zero;
    Native.EnumWindows((handle, _) => {
      if (handle == window.Handle || !Native.IsWindow(handle) || !IsWebView(handle)) return true;
      if (!SameTitle(Native.TitleOf(handle), title) || !BigEnough(handle)) return true;
      found = handle;
      return false;
    }, IntPtr.Zero);
    window.Content = found;
    return found;
  }

  public static List<Window> All() {
    var list = new List<Window>();
    var views = new List<Window>();
    Native.EnumWindows((handle, _) => {
      if (!Shown(handle)) return true;
      var title = Native.TitleOf(handle);
      if (title.Length == 0 || Ignored.Contains(title)) return true;
      if ((Native.GetWindowLong(handle, -20) & 0x80) != 0) return true;
      uint pid;
      Native.GetWindowThreadProcessId(handle, out pid);
      pid = RealPid(handle, pid);
      var window = new Window { Handle = handle, Title = title, Pid = pid, Process = ProcessName(pid) };
      if (IsWebView(handle)) views.Add(window); else list.Add(window);
      return true;
    }, IntPtr.Zero);
    foreach (var view in views.ToList()) {
      if (!BigEnough(view.Handle)) continue;
      var host = list.FirstOrDefault(other => Native.ClassOf(other.Handle) == "WinUIDesktopWin32WindowClass" && SameTitle(other.Title, view.Title));
      if (host == null) { list.Add(view); continue; }
      host.Content = view.Handle;
      views.Remove(view);
    }
    return list;
  }

  static int Score(Window window, string app) {
    var process = Args.Match(window.Process, app);
    // "CalculatorApp" for "Calculator".
    if (process == 0 && Args.Plain(app).Length > 3 && Args.Plain(window.Process).StartsWith(Args.Plain(app))) process = 70;
    return Math.Max(Args.Match(window.Title, app), process);
  }

  public static Window TryFind(string app) {
    if (string.IsNullOrEmpty(app)) {
      var active = Native.GetForegroundWindow();
      var windows = All();
      return windows.FirstOrDefault(window => window.Handle == active) ?? windows.FirstOrDefault();
    }
    // The list is in screen order, so a tie goes to the window in front.
    var open = All();
    return Args.Names(app).Select(name => open.Select(window => new { window, score = Score(window, name) })
        .Where(entry => entry.score > 0)
        .OrderByDescending(entry => entry.score)
        .Select(entry => entry.window)
        .FirstOrDefault())
      .FirstOrDefault(window => window != null);
  }

  public static Window Find(string app) {
    var window = TryFind(app);
    if (window == null) throw new Problem("Não há janela aberta de \"" + app + "\". Abertas:\n" + Describe());
    return window;
  }

  public static string Describe() {
    var active = Native.GetForegroundWindow();
    var lines = All().Select(window =>
      (window.Handle == active ? "* " : "  ") + window.Process + ": " + Args.Clip(window.Title, 90) +
      (Native.IsIconic(window.Handle) ? " (minimizada)" : ""));
    return string.Join("\n", lines);
  }

  /// <summary>Foreground process name + user idle milliseconds (never exposes window titles).</summary>
  public static Dictionary<string, object> ForegroundInfo() {
    var active = Native.GetForegroundWindow();
    string process = "";
    if (active != IntPtr.Zero) {
      uint pid;
      Native.GetWindowThreadProcessId(active, out pid);
      pid = RealPid(active, pid);
      process = ProcessName(pid);
    }
    var info = new Native.LASTINPUTINFO { cbSize = (uint)Marshal.SizeOf(typeof(Native.LASTINPUTINFO)) };
    long idleMs = 0;
    if (Native.GetLastInputInfo(ref info)) {
      idleMs = unchecked((uint)Environment.TickCount - info.dwTime);
    }
    return new Dictionary<string, object> { { "process", process }, { "idleMs", idleMs } };
  }

  /// <summary>The window, after its menus and dialogs, which are on top of it.</summary>
  public static List<IntPtr> Surfaces(Window window) {
    var list = new List<IntPtr>();
    Native.EnumWindows((handle, _) => {
      if (handle == window.Handle || !Shown(handle)) return true;
      uint pid;
      Native.GetWindowThreadProcessId(handle, out pid);
      var owned = Native.GetWindow(handle, 4) == window.Handle;
      var title = Native.TitleOf(handle);
      var popup = pid == window.Pid && (title.Length == 0 || title == "PopupHost") && Native.HasSize(handle) && !Shell.Contains(Native.ClassOf(handle));
      if (owned || popup) list.Add(handle);
      return true;
    }, IntPtr.Zero);
    list.Add(window.Handle);
    return list;
  }

  public static void Restore(Window window) {
    if (!Native.IsIconic(window.Handle)) return;
    Native.ShowWindow(window.Handle, 9);
    Thread.Sleep(350);
  }

  static bool InFront(Window window) {
    var active = Native.GetForegroundWindow();
    return active == window.Handle || Native.GetWindow(active, 4) == window.Handle ||
      (active != IntPtr.Zero && Surfaces(window).Contains(active));
  }

  // After a click through accessibility, apps made with web pages leave the
  // keyboard on an inner window that ignores every key.
  static void FreeKeyboard() {
    var active = Native.GetForegroundWindow();
    uint ignored;
    var thread = Native.GetWindowThreadProcessId(active, out ignored);
    var info = new Native.GUITHREADINFO { size = Marshal.SizeOf(typeof(Native.GUITHREADINFO)) };
    if (!Native.GetGUIThreadInfo(thread, ref info)) return;
    if (info.focus != IntPtr.Zero && Native.ClassOf(info.focus) != "Chrome_RenderWidgetHostHWND") return;
    var mine = Native.GetCurrentThreadId();
    Native.AttachThreadInput(mine, thread, true);
    Native.SetFocus(active);
    Native.AttachThreadInput(mine, thread, false);
    Thread.Sleep(30);
  }

  /// <summary>Real keys go to the active window, so nothing is typed unless it is the right one.</summary>
  public static void Activate(Window window) {
    Restore(window);
    for (var attempt = 0; attempt < 4; attempt++) {
      if (InFront(window)) {
        FreeKeyboard();
        return;
      }
      uint ignored;
      var active = Native.GetWindowThreadProcessId(Native.GetForegroundWindow(), out ignored);
      var mine = Native.GetCurrentThreadId();
      if (attempt > 1) Input.Tap(0x12);
      Native.AttachThreadInput(mine, active, true);
      Native.BringWindowToTop(window.Handle);
      Native.SetForegroundWindow(window.Handle);
      Native.AttachThreadInput(mine, active, false);
      Thread.Sleep(120);
    }
    if (!InFront(window)) throw new Problem("O Windows não deixou trazer \"" + window.Title + "\" para a frente. Ela pode estar aberta como administrador.");
  }
}

// ---- Programs ----

static class Apps {
  static List<KeyValuePair<string, string>> list;

  /// <summary>Everything in the Start menu, by name.</summary>
  public static List<KeyValuePair<string, string>> All() {
    if (list != null) return list;
    var found = new List<KeyValuePair<string, string>>();
    dynamic shell = Activator.CreateInstance(Type.GetTypeFromProgID("Shell.Application"));
    foreach (dynamic item in shell.NameSpace("shell:AppsFolder").Items()) {
      found.Add(new KeyValuePair<string, string>((string)item.Name, (string)item.Path));
    }
    return list = found;
  }

  static string PathOf(string name) {
    return Args.Names(name).Select(wanted => All().Select(app => new { app.Value, score = Args.Match(app.Key, wanted), app.Key.Length })
        .Where(app => app.score >= 60)
        .OrderByDescending(app => app.score).ThenBy(app => app.Length)
        .Select(app => app.Value)
        .FirstOrDefault())
      .FirstOrDefault(path => path != null);
  }

  static bool IsAddress(string target) {
    var colon = target.IndexOf(':');
    return colon > 1 && target.Substring(0, colon).All(letter => char.IsLetterOrDigit(letter) || "+-.".IndexOf(letter) >= 0);
  }

  // What to look for when it was already open and no new window shows up.
  static string WindowOf(string target, bool address) {
    if (!address) return File.Exists(target) || Directory.Exists(target) ? Path.GetFileName(target.TrimEnd('\\')) : target;
    var scheme = target.Substring(0, target.IndexOf(':')).ToLowerInvariant();
    if (scheme == "ms-settings") return "SystemSettings";
    return scheme.StartsWith("http") || scheme == "shell" ? null : scheme;
  }

  /// <summary>Opens a program by name, a file or an address, and waits for its window.</summary>
  public static Window Open(string target, Window current) {
    var before = new HashSet<IntPtr>(Desktop.All().Select(window => window.Handle));
    var active = Native.GetForegroundWindow();
    var address = IsAddress(target);
    var app = address || File.Exists(target) || Directory.Exists(target) ? null : PathOf(target);
    try {
      if (app != null) Process.Start("explorer.exe", "shell:AppsFolder\\" + app);
      else Process.Start(new ProcessStartInfo(target) { UseShellExecute = true });
    } catch (Win32Exception) {
      throw new Problem("Não encontrei \"" + target + "\" neste computador.");
    }
    if (address && current != null) {
      Thread.Sleep(300);
      return current;
    }
    var name = WindowOf(target, address);
    var clock = Stopwatch.StartNew();
    while (clock.ElapsedMilliseconds < 9000) {
      Program.CheckCancelled();
      Thread.Sleep(120);
      var windows = Desktop.All();
      var opened = windows.FirstOrDefault(window => !before.Contains(window.Handle));
      if (opened == null && name != null) opened = Desktop.TryFind(name);
      // A program that was already open only comes to the front.
      // Without knowing its name, only after a while: the person may be changing windows.
      if (opened == null && Native.GetForegroundWindow() != active && clock.ElapsedMilliseconds > (name == null ? 800 : 3000)) opened = windows.FirstOrDefault(window => window.Handle == Native.GetForegroundWindow());
      if (opened == null) continue;
      if (Native.IsIconic(opened.Handle)) Desktop.Restore(opened);
      return opened;
    }
    if (address) return current;
    throw new Problem("Mandei abrir \"" + target + "\", mas nenhuma janela apareceu em 9 segundos.");
  }
}

// ---- Elements ----

static class Reader {
  static readonly Dictionary<ControlType, KeyValuePair<string, int>> Kinds = new Dictionary<ControlType, KeyValuePair<string, int>> {
    { ControlType.Edit, Kind("campo", 7) }, { ControlType.ComboBox, Kind("lista", 7) }, { ControlType.Button, Kind("botão", 6) },
    { ControlType.SplitButton, Kind("botão", 6) }, { ControlType.CheckBox, Kind("caixa", 6) }, { ControlType.RadioButton, Kind("opção", 6) },
    { ControlType.MenuItem, Kind("menu", 6) }, { ControlType.TabItem, Kind("aba", 6) }, { ControlType.Slider, Kind("controle", 6) },
    { ControlType.Spinner, Kind("número", 6) }, { ControlType.Hyperlink, Kind("link", 5) }, { ControlType.TreeItem, Kind("item", 4) },
    { ControlType.ListItem, Kind("item", 4) }, { ControlType.DataItem, Kind("item", 3) }, { ControlType.Document, Kind("documento", 2) },
    { ControlType.Text, Kind("texto", 1) },
  };
  static readonly Condition Useful = new OrCondition(
    Kinds.Keys.Select(type => (Condition)new PropertyCondition(AutomationElement.ControlTypeProperty, type)).ToArray());
  static readonly HashSet<ControlType> Writable = new HashSet<ControlType> { ControlType.Edit, ControlType.ComboBox, ControlType.Document, ControlType.Slider, ControlType.Spinner };
  static readonly Regex ScrollBar = new Regex("(Small|Large)(Increase|Decrease|Increment|Decrement)$");
  static readonly Dictionary<int, AutomationElement> References = new Dictionary<int, AutomationElement>();
  static readonly Dictionary<string, int> Known = new Dictionary<string, int>();
  static int next = 1;

  static KeyValuePair<string, int> Kind(string name, int rank) {
    return new KeyValuePair<string, int>(name, rank);
  }

  static T Cached<T>(AutomationElement element, AutomationProperty property, T fallback) {
    var value = element.GetCachedPropertyValue(property, true);
    return value is T ? (T)value : fallback;
  }

  static CacheRequest Wanted() {
    var cache = new CacheRequest();
    foreach (var property in new[] {
      AutomationElement.NameProperty, AutomationElement.ControlTypeProperty, AutomationElement.IsOffscreenProperty,
      AutomationElement.IsEnabledProperty, AutomationElement.IsPasswordProperty, AutomationElement.AutomationIdProperty,
      AutomationElement.HelpTextProperty, AutomationElement.ClassNameProperty, AutomationElement.RuntimeIdProperty, ValuePattern.ValueProperty,
      TogglePattern.ToggleStateProperty, SelectionItemPattern.IsSelectedProperty, ExpandCollapsePattern.ExpandCollapseStateProperty,
    }) cache.Add(property);
    return cache;
  }

  // While a program redraws its content, Windows answers with errors that go away.
  static AutomationElementCollection FindAll(IntPtr handle) {
    for (var attempt = 0; attempt < 6; attempt++) {
      try {
        using (Wanted().Activate()) return AutomationElement.FromHandle(handle).FindAll(TreeScope.Descendants, Useful);
      } catch (ElementNotAvailableException) {
      } catch (COMException) {
      }
      if (!Native.IsWindow(handle)) break;
      Thread.Sleep(200);
    }
    return null;
  }

  /// <summary>All useful elements at once: one call to the program instead of thousands.</summary>
  public static List<Item> Scan(IntPtr handle) {
    var items = new List<Item>();
    var found = FindAll(handle);
    if (found == null) return items;
    foreach (AutomationElement element in found) {
      Item item = null;
      // An element may disappear while the list is being read.
      try { item = Describe(element); } catch (ElementNotAvailableException) { } catch (COMException) { }
      if (item != null) items.Add(item);
    }
    return items;
  }

  static Item Describe(AutomationElement element) {
    var type = element.Cached.ControlType;
    // The cells of a list of files say they are fields, and writing in the one
    // called "Name" renames the file. Here they are only text.
    var cell = element.Cached.ClassName == "UIProperty";
    if (cell) type = ControlType.Text;
    var value = Cached(element, AutomationElement.IsPasswordProperty, false) ? "" : Cached(element, ValuePattern.ValueProperty, "");
    var name = element.Cached.Name;
    var field = type == ControlType.Edit || type == ControlType.ComboBox;
    if (string.IsNullOrWhiteSpace(name) && field) {
      name = Cached(element, AutomationElement.HelpTextProperty, "");
      // WhatsApp's search box loses its placeholder name after the first use
      // and only keeps the automatic id; its class still tells what it is.
      if (name.Length == 0 && element.Cached.ClassName.IndexOf("html-input", StringComparison.OrdinalIgnoreCase) >= 0) name = "Pesquisar ou começar uma nova conversa";
      if (name.Length == 0) name = element.Cached.AutomationId;
    }
    if (string.IsNullOrWhiteSpace(name) && !field) return null;
    if (ScrollBar.IsMatch(element.Cached.AutomationId)) return null;
    if (cell) {
      if (value.Length == 0 || element.Cached.AutomationId == "System.ItemNameDisplay") return null;
      name += ": " + value;
    }
    var notes = new List<string>();
    var toggle = Cached(element, TogglePattern.ToggleStateProperty, ToggleState.Indeterminate);
    if (toggle == ToggleState.On) notes.Add("marcado");
    if (toggle == ToggleState.Off && type != ControlType.Button) notes.Add("desmarcado");
    if (Cached(element, SelectionItemPattern.IsSelectedProperty, false)) notes.Add("selecionado");
    if (type != ControlType.Text && !element.Cached.IsEnabled) notes.Add("desativado");
    return new Item {
      Element = element,
      Type = type,
      Name = name.Trim(),
      Value = field || type == ControlType.Slider || type == ControlType.Spinner ? value : "",
      Notes = string.Join(", ", notes),
      Hidden = element.Cached.IsOffscreen,
      Disabled = !element.Cached.IsEnabled,
      Rank = Kinds[type].Value,
    };
  }

  // Some popups show up both on their own and inside the window.
  static List<Item> ScanAll(Window window) {
    var seen = new HashSet<int>();
    var handles = Desktop.Surfaces(window);
    var content = Desktop.ContentOf(window);
    if (content != IntPtr.Zero && !handles.Contains(content)) handles.Add(content);
    return handles.SelectMany(Scan).Where(item => seen.Add(Reference(item))).ToList();
  }

  // A row, its link and its button often repeat the same name: only the most useful one stays.
  static List<Item> WithoutRepeats(List<Item> items) {
    var result = new List<Item>();
    foreach (var item in items) {
      var last = result.Count > 0 ? result[result.Count - 1] : null;
      if (last != null && item.Name.Length > 0 && last.Name == item.Name) {
        if (item.Rank > last.Rank) result[result.Count - 1] = item;
        continue;
      }
      result.Add(item);
    }
    return result;
  }

  public static int Reference(Item item) {
    int id;
    var key = string.Join(".", ((int[])item.Element.GetCachedPropertyValue(AutomationElement.RuntimeIdProperty)));
    if (!Known.TryGetValue(key, out id)) {
      if (Known.Count > 20000) { Known.Clear(); References.Clear(); }
      Known[key] = id = next++;
    }
    References[id] = item.Element;
    return id;
  }

  public static AutomationElement ByReference(int id) {
    AutomationElement element;
    if (!References.TryGetValue(id, out element)) throw new Problem("Não existe o elemento [" + id + "]. Leia a janela de novo.");
    return element;
  }

  /// <summary>Text still being typed inside a field is a draft, not a result.</summary>
  public static bool InsideField(AutomationElement element) {
    try {
      var parent = TreeWalker.ControlViewWalker.GetParent(element);
      for (var depth = 0; depth < 4 && parent != null && parent != AutomationElement.RootElement; depth++) {
        var type = parent.Current.ControlType;
        if (type == ControlType.Edit || type == ControlType.ComboBox || type == ControlType.Document) return true;
        parent = TreeWalker.ControlViewWalker.GetParent(parent);
      }
    } catch (ElementNotAvailableException) { } catch (COMException) { }
    return false;
  }

  public static string Label(Item item) {
    var text = Kinds[item.Type].Key + " \"" + Args.Clip(item.Name, 110) + "\"";
    if (!string.IsNullOrWhiteSpace(item.Value) && item.Value != item.Name) text += " valor=\"" + Args.Clip(item.Value, 200) + "\"";
    return item.Notes.Length > 0 ? text + " (" + item.Notes + ")" : text;
  }

  static string Line(Item item) {
    return item.Rank > 1 ? "[" + Reference(item) + "] " + Label(item) : Label(item);
  }

  /// <summary>What the window shows. With `deep`, also what would appear by scrolling.</summary>
  public static string Read(Window window, string find, int max, bool deep) {
    Desktop.Restore(window);
    var items = WithoutRepeats(ScanAll(window));
    // Browsers and apps made with them only build this list after someone asks for it.
    if (items.Count(item => item.Rank > 2) < 4) {
      Thread.Sleep(700);
      items = WithoutRepeats(ScanAll(window));
    }
    var lines = new List<string> { "Janela: " + Native.TitleOf(window.Handle) + " (" + window.Process + ")" };
    if (string.IsNullOrEmpty(find)) {
      var visible = items.Where(item => !item.Hidden).ToList();
      lines.AddRange(visible.Take(max).Select(Line));
      if (visible.Count > max) lines.Add("(+" + (visible.Count - max) + " elementos; use find)");
      var hidden = items.Where(item => item.Hidden).ToList();
      if (hidden.Count > 0 && (!deep || visible.Count >= max)) lines.Add("(+" + hidden.Count + " fora da parte visível; use " + (deep ? "find" : "pc_read") + ")");
      else if (hidden.Count > 0) {
        lines.Add("Fora da parte visível, e também pode ser clicado:");
        lines.AddRange(hidden.Take(max - visible.Count).Select(Line));
        if (hidden.Count > max - visible.Count) lines.Add("(+" + (hidden.Count - max + visible.Count) + " elementos; use find)");
      }
      if (visible.Count == 0) lines.Add("Este programa não informa os seus elementos. Use pc_look.");
    } else {
      var matches = items.Where(item => Args.Match(item.Name + " " + item.Value, find) > 0).ToList();
      lines.AddRange(matches.Take(max).Select(Line));
      if (matches.Count == 0) lines.Add("Nada com \"" + find + "\".");
    }
    return string.Join("\n", lines);
  }

  static readonly Regex SecretFieldName = new Regex(@"\b(password|passcode|passwd|senha|palavra[- ]passe|pin|otp|cvv|cvc|card\s*number|n[uú]mero\s+do\s+cart[aã]o|c[oó]digo\s+de\s+seguran[cç]a)\b", RegexOptions.IgnoreCase);

  public static bool IsPasswordElement(AutomationElement element, string fallbackName = "") {
    if (element == null) return false;
    try {
      if (element.Current.IsPassword) return true;
      var name = element.Current.Name ?? "";
      if (SecretFieldName.IsMatch(name)) return true;
      var help = element.Current.HelpText ?? "";
      if (SecretFieldName.IsMatch(help)) return true;
      var autoId = element.Current.AutomationId ?? "";
      if (SecretFieldName.IsMatch(autoId)) return true;
    } catch (ElementNotAvailableException) { } catch (COMException) { }
    return !string.IsNullOrEmpty(fallbackName) && SecretFieldName.IsMatch(fallbackName);
  }

  /// <summary>True when any visible password control exists in the window.</summary>
  public static bool HasPassword(Window window) {
    if (window == null) return false;
    var handles = Desktop.Surfaces(window);
    var content = Desktop.ContentOf(window);
    if (content != IntPtr.Zero && !handles.Contains(content)) handles.Add(content);
    var cond = new PropertyCondition(AutomationElement.IsPasswordProperty, true);
    foreach (var handle in handles) {
      try {
        var found = AutomationElement.FromHandle(handle).FindFirst(TreeScope.Descendants, cond);
        if (found != null && !found.Current.IsOffscreen) return true;
      } catch (ElementNotAvailableException) { } catch (COMException) { }
    }
    return false;
  }

  /// <summary>Visible clickable elements with screen bounding boxes (for numbered tags and target lock).</summary>
  public static List<Dictionary<string, object>> ClickableBoxes(Window window, int max = 120) {
    var items = WithoutRepeats(ScanAll(window));
    var boxes = new List<Dictionary<string, object>>();
    var winRect = Native.AreaOf(window.Handle);
    var tag = 1;
    foreach (var item in items) {
      if (tag > max) break;
      if (item.Hidden || item.Disabled || item.Type == ControlType.Text) continue;
      try {
        var rect = item.Element.Current.BoundingRectangle;
        if (rect.IsEmpty || rect.Width < 6 || rect.Height < 6) continue;
        // Skip tiny/out-of-window elements
        if (rect.Right < winRect.Left || rect.Left > winRect.Right || rect.Bottom < winRect.Top || rect.Top > winRect.Bottom) continue;
        boxes.Add(new Dictionary<string, object> {
          { "tag", tag++ },
          { "name", Args.Clip(item.Name, 80) },
          { "kind", Kinds[item.Type].Key },
          { "x", (int)rect.Left },
          { "y", (int)rect.Top },
          { "w", (int)rect.Width },
          { "h", (int)rect.Height },
          { "cx", (int)(rect.Left + rect.Width / 2) },
          { "cy", (int)(rect.Top + rect.Height / 2) },
        });
      } catch (ElementNotAvailableException) { } catch (COMException) { }
    }
    return boxes;
  }

  /// <summary>Best match first or, with `inOrder`, the first good one on the screen.</summary>
  public static List<Item> Candidates(Window window, string wanted, bool field, bool inOrder) {
    return ScanAll(window)
      .Where(item => !field || Writable.Contains(item.Type))
      .Select((item, index) => new { item, index, score = Score(item, wanted) })
      .Where(entry => entry.score > (inOrder ? 40 : 0))
      .OrderByDescending(entry => inOrder ? 0 : entry.score).ThenBy(entry => entry.index)
      .Select(entry => { entry.item.Score = entry.score; return entry.item; })
      .ToList();
  }

  static int Score(Item item, string wanted) {
    if (wanted == null) return item.Disabled || item.Hidden ? 1 : 50 + item.Rank;
    var score = Args.Match(item.Name, wanted);
    if (score == 0) return 0;
    return Math.Max(1, score + item.Rank - (item.Hidden ? 15 : 0) - (item.Disabled ? 30 : 0));
  }
}

// ---- Steps ----

class Routine {
  const int WaitMs = 6000;
  const int ResultLines = 70;
  Window window;
  readonly List<string> done = new List<string>();

  public Routine(string app) {
    window = string.IsNullOrEmpty(app) ? null : Desktop.TryFind(app);
    if (window == null && !string.IsNullOrEmpty(app)) pendingApp = app;
  }

  // The first step may be the one that opens it.
  string pendingApp;

  Window Target() {
    if (window == null) window = Desktop.Find(pendingApp);
    return window;
  }

  public Dictionary<string, object> Run(List<Dictionary<string, object>> steps) {
    string error = null;
    using (var watch = new AbortWatch()) {
      for (var i = 0; i < steps.Count && error == null; i++) {
        try {
          Program.CheckCancelled();
          watch.CheckMouseMoved();
          EmitStepStart(steps[i], i + 1, steps.Count);
          Step(steps[i]);
          watch.SyncMouse();
          Follow();
        } catch (Exception err) {
          if (!(err is Problem || err is ElementNotAvailableException || err is InvalidOperationException || err is COMException || err is ArgumentException)) throw;
          error = "Parei no passo " + (i + 1) + " de " + steps.Count + ": " + err.Message;
        }
      }
    }
    if (error == null) Thread.Sleep(250);
    Program.EmitEvent("pilot", new Dictionary<string, object> {
      { "phase", error == null ? "done" : "halted" },
      { "label", error == null ? (done.Count > 0 ? done[done.Count - 1] : "Concluído") : error },
    });
    var text = done.Count > 0 ? "Feito: " + string.Join("; ", done) + "." : "";
    if (error != null) text += "\n" + error;
    var state = window == null ? Desktop.Describe() : TryRead();
    return new Dictionary<string, object> { { "complete", error == null }, { "text", (text + "\n" + state).Trim() }, { "title", window == null ? "" : Native.TitleOf(window.Handle) } };
  }

  void EmitStepStart(Dictionary<string, object> step, int index, int total) {
    string verb = "step";
    string label = "";
    if (step.ContainsKey("click")) { verb = "click"; label = Args.Clip(Args.Text(step, "click"), 40); }
    else if (step.ContainsKey("type")) { verb = "type"; label = Args.Clip(Args.Text(step, "into") ?? Args.Text(step, "type"), 40); }
    else if (step.ContainsKey("open")) { verb = "open"; label = Args.Clip(Args.Text(step, "open"), 40); }
    else if (step.ContainsKey("key")) { verb = "key"; label = Args.Clip(Args.Text(step, "key"), 30); }
    else if (step.ContainsKey("scroll")) { verb = "scroll"; label = Args.Text(step, "scroll") == "up" ? "Para cima" : "Para baixo"; }
    else if (step.ContainsKey("wait")) { verb = "wait"; label = Args.Clip(Args.Text(step, "wait"), 30); }
    else if (step.ContainsKey("spotify")) { verb = "spotify"; label = Args.Clip(Args.Text(step, "spotify"), 40); }
    else if (step.ContainsKey("whatsapp")) { verb = "whatsapp"; label = "WhatsApp"; }
    Program.EmitEvent("pilot", new Dictionary<string, object> {
      { "phase", "step" },
      { "step", index },
      { "total", total },
      { "verb", verb },
      { "label", label },
    });
  }

  static void EmitTarget(AutomationElement element, string verb, string label) {
    if (element == null) return;
    try {
      var area = element.Current.BoundingRectangle;
      if (area.IsEmpty || area.Width < 2 || area.Height < 2) return;
      Program.EmitEvent("pilot", new Dictionary<string, object> {
        { "phase", "target" },
        { "verb", verb },
        { "label", Args.Clip(label, 40) },
        { "x", (int)(area.Left + area.Width / 2) },
        { "y", (int)(area.Top + area.Height / 2) },
        { "rect", new Dictionary<string, object> { { "x", (int)area.Left }, { "y", (int)area.Top }, { "w", (int)area.Width }, { "h", (int)area.Height } } },
      });
    } catch (ElementNotAvailableException) { } catch (COMException) { }
  }

  string TryRead() {
    if (!Native.IsWindowVisible(window.Handle)) return "A janela foi fechada.";
    try { return Reader.Read(window, null, ResultLines, false); } catch (Exception err) { return "Não consegui ler a janela: " + err.Message; }
  }

  // Clicking may open another window of the same program, such as "Save as".
  void Follow() {
    if (window == null) return;
    var active = Native.GetForegroundWindow();
    if (active == window.Handle) return;
    var opened = Desktop.All().FirstOrDefault(other => other.Handle == active && other.Pid == window.Pid);
    if (opened != null) window = opened;
  }

  void Step(Dictionary<string, object> step) {
    if (step.ContainsKey("open")) {
      var target = Args.Text(step, "open");
      window = Apps.Open(target, window);
      done.Add("abri " + target);
    } else if (step.ContainsKey("app")) {
      window = Desktop.Find(Args.Text(step, "app"));
      done.Add("fui para " + window.Title);
    } else if (step.ContainsKey("click")) {
      Click(step);
    } else if (step.ContainsKey("type")) {
      Type(step);
    } else if (step.ContainsKey("key")) {
      var times = Math.Max(1, Math.Min(50, Args.Number(step, "times", 1)));
      // Volume and media keys work from anywhere.
      if (!Input.IsGlobal(Args.Text(step, "key"))) Desktop.Activate(Target());
      for (var i = 0; i < times; i++) {
        Input.Press(Args.Text(step, "key"));
        Thread.Sleep(40);
      }
      done.Add("apertei " + Args.Text(step, "key"));
    } else if (step.ContainsKey("wait")) {
      Wait(step);
    } else if (step.ContainsKey("scroll")) {
      Scroll(step);
    } else if (step.ContainsKey("volume")) {
      done.Add("volume do Windows em " + Audio.Set(Args.Text(step, "volume")) + "%");
    } else if (step.ContainsKey("media")) {
      var answer = Media.Run(Args.Text(step, "media"));
      if (answer == "none") throw new Problem("nenhum programa está tocando mídia.");
      done.Add("mídia: " + Args.Text(step, "media") + (answer == "already" ? " (já estava assim)" : ""));
    } else if (step.ContainsKey("spotify")) {
      window = Spotify.Play(Args.Text(step, "spotify"));
      done.Add("está tocando " + window.Title + " no Spotify");
    } else if (step.ContainsKey("whatsapp")) {
      var request = step["whatsapp"] as Dictionary<string, object>;
      if (request == null) throw new Problem("O passo whatsapp precisa de to e message.");
      WhatsApp(request);
    } else {
      throw new Problem("Passo desconhecido. Use open, app, click, type, key, wait, scroll, volume, media, spotify ou whatsapp.");
    }
  }

  // ---- WhatsApp ----

  static readonly Regex ClockInName = new Regex(@"\s+\d{1,2}:\d{2}\b");
  static readonly Regex DateInName = new Regex(@"\s+(?:\d{1,2}/\d{1,2}(?:/\d{2,4})?|ontem|hoje|segunda(?:-feira)?|ter[cç]a(?:-feira)?|quarta(?:-feira)?|quinta(?:-feira)?|sexta(?:-feira)?|s[aá]bado|domingo)\b.*$", RegexOptions.IgnoreCase);

  // "Stalin 17:15 https://... preview" and "Stalin 17:15" are both the chat "Stalin".
  static string ChatName(string row) {
    var text = row ?? "";
    var cut = ClockInName.Match(text);
    if (!cut.Success) cut = DateInName.Match(text);
    if (cut.Success) text = text.Substring(0, cut.Index);
    return Regex.Replace(text, @"\s+\((você|voce|you)\)\s*$", "", RegexOptions.IgnoreCase).Trim();
  }

  Item FindChat(string contact, int timeout) {
    var clock = Stopwatch.StartNew();
    for (;;) {
      Program.CheckCancelled();
      var matches = Reader.Candidates(Target(), contact, false, false)
        .Where(item => (item.Type == ControlType.DataItem || item.Type == ControlType.ListItem) &&
          Args.Plain(ChatName(item.Name)) == Args.Plain(contact)).ToList();
      if (matches.Count > 0) {
        var usable = matches.FirstOrDefault(item => CanInvoke(item.Element));
        return usable ?? matches[0];
      }
      if (clock.ElapsedMilliseconds > timeout) throw new Problem("não achei o contato \"" + contact + "\" no WhatsApp.");
      Thread.Sleep(200);
    }
  }

  Item Composer() {
    return Reader.Candidates(Target(), "Digite uma mensagem", true, false).FirstOrDefault(item => item.Type == ControlType.Edit);
  }

  Dictionary<string, object> Write(string into, string text, bool enter = false) {
    return new Dictionary<string, object> { { "into", into }, { "type", text }, { "enter", enter } };
  }

  void WhatsApp(Dictionary<string, object> request) {
    var contact = Args.Text(request, "to");
    var message = Args.Text(request, "message");
    if (string.IsNullOrWhiteSpace(contact)) throw new Problem("falta o contato do WhatsApp.");
    if (string.IsNullOrEmpty(message)) throw new Problem("falta o texto da mensagem.");
    if (window == null) {
      window = Desktop.TryFind("WhatsApp");
      if (window == null) window = Apps.Open("WhatsApp", null);
    }
    Desktop.Activate(window);
    // Start from an empty search, then wait for the exact conversation row.
    var search = Locate("Pesquisar", true, 1, WaitMs);
    var current = Shown(search.Element);
    if (current != null && current.Trim().Length > 0) Type(Write("Pesquisar", ""));
    Type(Write("Pesquisar", contact));
    var row = FindChat(contact, WaitMs);
    done.Add("procurei " + contact);
    if (!Invoke(row.Element)) Point(row.Element, false, false);
    // Only write once the right conversation is in front, so the message never
    // falls into another chat.
    Item composer = null;
    var clock = Stopwatch.StartNew();
    while (clock.ElapsedMilliseconds < WaitMs) {
      Program.CheckCancelled();
      var found = Composer();
      if (found != null && Args.Plain(found.Name).Contains(Args.Plain(contact))) { composer = found; break; }
      Thread.Sleep(150);
    }
    if (composer == null) throw new Problem("cliquei em \"" + contact + "\", mas a conversa não abriu.");
    done.Add("abri a conversa com " + contact);
    Desktop.Activate(window);
    // A draft left by the person is replaced by this message.
    Type(Write("Digite uma mensagem", ""));
    Type(Write("Digite uma mensagem", message, true));
    // A sent message takes the text out of the field and puts the microphone button back.
    var sent = false;
    clock = Stopwatch.StartNew();
    while (clock.ElapsedMilliseconds < 2500) {
      var after = Composer();
      if (after != null) {
        var left = Shown(after.Element);
        if (left == null || left.Trim().Length == 0) { sent = true; break; }
      }
      Thread.Sleep(100);
    }
    if (!sent) throw new Problem("escrevi \"" + Args.Clip(message, 40) + "\" para " + contact + ", mas não consegui confirmar que a mensagem saiu.");
    done.Add("mandei \"" + Args.Clip(message, 60) + "\" para " + contact + " no WhatsApp");
    var clear = Reader.Candidates(Target(), "End icon button", false, false).FirstOrDefault(item => item.Type == ControlType.Button && CanInvoke(item.Element));
    if (clear != null) { Invoke(clear.Element); Thread.Sleep(200); }
  }

  static int? AsReference(string target) {
    int id;
    var text = (target ?? "").Trim();
    return int.TryParse(text.Trim('[', ']'), out id) && (text.StartsWith("[") || id > 9) ? id : (int?)null;
  }

  Item Locate(string wanted, bool field, int nth, int timeout, bool inOrder = false, bool actionable = false) {
    var clock = Stopwatch.StartNew();
    for (;;) {
      Program.CheckCancelled();
      var found = Reader.Candidates(Target(), wanted, field, inOrder);
      // The exact name may still be loading, so a loose match waits a little.
      if (found.Count >= nth && (wanted == null || inOrder || found[nth - 1].Score >= 65 || clock.ElapsedMilliseconds > 1200)) {
        if (actionable && !inOrder && nth == 1) {
          // Web pages often repeat the same name on a row and on its inner
          // clickable element. Prefer the one that can be clicked directly.
          var pick = found[0];
          foreach (var item in found.Take(12)) {
            if (item.Score < pick.Score - 10) break;
            if (CanInvoke(item.Element)) return item;
          }
          return pick;
        }
        return found[nth - 1];
      }
      if (clock.ElapsedMilliseconds > timeout) break;
      Thread.Sleep(150);
    }
    throw new Problem(wanted == null ? "não achei um campo para escrever." : "não achei \"" + wanted + "\" na janela \"" + Native.TitleOf(Target().Handle) + "\".");
  }

  void Click(Dictionary<string, object> step) {
    var wanted = Args.Text(step, "click");
    Desktop.Restore(Target());
    var reference = AsReference(wanted);
    AutomationElement element;
    string label;
    if (reference != null) {
      element = Reader.ByReference(reference.Value);
      label = "[" + reference + "]";
    } else {
      var item = Locate(wanted, false, Math.Max(1, Args.Number(step, "nth", 1)), Args.Number(step, "timeout", WaitMs / 1000) * 1000, Args.Flag(step, "first"), true);
      if (item.Disabled) throw new Problem("\"" + item.Name + "\" está desativado agora.");
      element = item.Element;
      label = Reader.Label(item);
    }
    var twice = Args.Flag(step, "double");
    var right = Args.Flag(step, "right");
    EmitTarget(element, "click", label);
    if (twice || right || Args.Flag(step, "real") || !Invoke(element)) Point(element, twice, right);
    done.Add((right ? "cliquei com o botão direito em " : "cliquei em ") + label);
    Thread.Sleep(120);
  }

  public static bool CanInvoke(AutomationElement element) {
    object pattern;
    if (element.TryGetCurrentPattern(InvokePattern.Pattern, out pattern)) return true;
    if (element.TryGetCurrentPattern(TogglePattern.Pattern, out pattern)) return true;
    if (element.TryGetCurrentPattern(SelectionItemPattern.Pattern, out pattern) && element.Current.ControlType != ControlType.ListItem) return true;
    if (element.TryGetCurrentPattern(ExpandCollapsePattern.Pattern, out pattern)) {
      return ((ExpandCollapsePattern)pattern).Current.ExpandCollapseState != ExpandCollapseState.LeafNode;
    }
    return false;
  }

  /// <summary>Uses the action the program itself offers, which works without moving the mouse.</summary>
  public static bool Invoke(AutomationElement element) {
    object pattern;
    Action action = null;
    if (element.TryGetCurrentPattern(InvokePattern.Pattern, out pattern)) action = ((InvokePattern)pattern).Invoke;
    else if (element.TryGetCurrentPattern(TogglePattern.Pattern, out pattern)) action = ((TogglePattern)pattern).Toggle;
    else if (element.TryGetCurrentPattern(SelectionItemPattern.Pattern, out pattern) && element.Current.ControlType != ControlType.ListItem) action = ((SelectionItemPattern)pattern).Select;
    else if (element.TryGetCurrentPattern(ExpandCollapsePattern.Pattern, out pattern)) {
      var expandable = (ExpandCollapsePattern)pattern;
      if (expandable.Current.ExpandCollapseState != ExpandCollapseState.LeafNode) {
        action = expandable.Current.ExpandCollapseState == ExpandCollapseState.Collapsed ? (Action)expandable.Expand : expandable.Collapse;
      }
    }
    if (action == null) return false;
    Exception failure;
    Attempt(action, out failure);
    return failure == null;
  }

  /// <summary>Some programs only return after the dialog they opened is closed, so nobody waits for them.</summary>
  static bool Attempt(Action action, out Exception failure) {
    Exception problem = null;
    var thread = new Thread(() => { try { action(); } catch (Exception err) { problem = err; } }) { IsBackground = true };
    thread.Start();
    var finished = thread.Join(1500);
    failure = problem;
    return finished;
  }

  void Point(AutomationElement element, bool twice, bool right) {
    object pattern;
    if (element.Current.IsOffscreen && element.TryGetCurrentPattern(ScrollItemPattern.Pattern, out pattern)) {
      ((ScrollItemPattern)pattern).ScrollIntoView();
      Thread.Sleep(200);
    }
    Desktop.Activate(Target());
    var area = element.Current.BoundingRectangle;
    if (area.IsEmpty || area.Width < 1) throw new Problem("O elemento não está visível na tela.");
    Input.Click((int)(area.Left + area.Width / 2), (int)(area.Top + area.Height / 2), twice ? 2 : 1, right);
  }

  void Type(Dictionary<string, object> step) {
    var text = Args.Text(step, "type") ?? "";
    var into = Args.Text(step, "into");
    var append = Args.Flag(step, "append");
    var real = Args.Flag(step, "real");
    var written = false;
    AutomationElement element = null;
    if (into != null) {
      var reference = AsReference(into);
      element = reference != null ? Reader.ByReference(reference.Value) : Locate(into, true, 1, WaitMs).Element;
      if (Program.GuardPasswords && Reader.IsPasswordElement(element, into)) {
        throw new Problem("Bloqueado por segurança: não digito em campos de senha, PIN, OTP ou cartão.");
      }
      EmitTarget(element, "type", into);
      // A document may hold work of the person, so it is never replaced.
      if (element.Current.ControlType == ControlType.Document) append = true;
      written = !real && SetValue(element, text, append);
      if (!written) {
        Desktop.Activate(Target());
        try { element.SetFocus(); } catch (InvalidOperationException) { Point(element, false, false); }
        Thread.Sleep(80);
        Input.Press(append ? "ctrl+end" : "ctrl+a");
        Thread.Sleep(30);
      }
    } else if (Program.GuardPasswords) {
      try {
        var focused = AutomationElement.FocusedElement;
        if (Reader.IsPasswordElement(focused)) {
          throw new Problem("Bloqueado por segurança: o campo focado é um campo de senha ou código.");
        }
      } catch (ElementNotAvailableException) { } catch (COMException) { }
    }
    if (!written) {
      Desktop.Activate(Target());
      var before = Shown(element);
      if (text.Length == 0 && !append && before != null) {
        // Erase what is there, retrying if the program is slow to answer.
        for (var round = 0; round < 3; round++) {
          var current = Shown(element);
          var many = Math.Min(200, (current ?? "").Trim('\n', '\r').Length);
          if (many == 0) break;
          for (var n = 0; n < many; n++) {
            Input.Press("backspace");
            Thread.Sleep(12);
            if (n % 4 == 3 || n == many - 1) {
              var mid = Shown(element);
              if (mid != null && mid.Trim('\n', '\r').Length == 0) break;
            }
          }
          Thread.Sleep(120);
          var left = Shown(element);
          if (left == null || left.Trim('\n', '\r').Length == 0) break;
        }
      } else {
        Input.Write(text, real);
      }
      if (before != null) {
        string after = before;
        var expected = Tidy(text);
        for (var tries = 0; tries < 10; tries++) {
          Thread.Sleep(100);
          after = Shown(element);
          if (after == null) break;
          if (text.Length == 0 && after.Trim().Length == 0) break;
          if (text.Length > 0 && !append && Tidy(after) == expected) break;
          if (text.Length > 0 && append && after != before) break;
        }
        if (text.Length == 0 && after != null && after.Trim().Length > 0) throw new Problem("não consegui apagar o texto de \"" + into + "\".");
        if (text.Length > 0 && !append && after != null && Tidy(after) != expected) throw new Problem("escrevi, mas \"" + into + "\" ficou com \"" + Args.Clip(after, 60) + "\".");
        if (text.Length > 0 && append && after == before) throw new Problem("escrevi, mas \"" + into + "\" não mudou. Tente outro campo ou real: true.");
      }
    }
    done.Add("escrevi \"" + Args.Clip(text, 40) + "\"");
    if (!Args.Flag(step, "enter")) return;
    if (written) {
      // The value went straight to the field, so the focus may be elsewhere.
      Desktop.Activate(Target());
      var reference = AsReference(into);
      (reference != null ? Reader.ByReference(reference.Value) : Locate(into, true, 1, WaitMs).Element).SetFocus();
      Thread.Sleep(60);
    }
    Input.Press("enter");
    done.Add("apertei enter");
    // Some chat fields opened inside WebView2 ignore the real Enter; in that
    // case use their own send button instead of typing the message again.
    if (!written && element != null) {
      Thread.Sleep(350);
      var left = Shown(element);
      if (left != null && Lines(left).Trim().Length > 0) {
        var send = Reader.Candidates(Target(), "Enviar", false, false).FirstOrDefault(item => item.Type == ControlType.Button && !item.Disabled && CanInvoke(item.Element));
        if (send == null) send = Reader.Candidates(Target(), "Send", false, false).FirstOrDefault(item => item.Type == ControlType.Button && !item.Disabled && CanInvoke(item.Element));
        if (send != null && Invoke(send.Element)) {
          done.Add("cliquei em " + Reader.Label(send));
          Thread.Sleep(200);
        }
      }
    }
  }

  static bool SetValue(AutomationElement element, string text, bool append) {
    object pattern;
    if (element.TryGetCurrentPattern(RangeValuePattern.Pattern, out pattern)) return SetNumber((RangeValuePattern)pattern, text);
    if (!element.TryGetCurrentPattern(ValuePattern.Pattern, out pattern)) return false;
    var field = (ValuePattern)pattern;
    if (field.Current.IsReadOnly) return false;
    // Programs made with web pages may show the value without noticing it.
    if (element.Current.FrameworkId == "Chrome") return false;
    text = Lines(text);
    if (append) {
      var before = Lines(field.Current.Value);
      var separate = element.Current.ControlType == ControlType.Document && before.Length > 0 && !before.EndsWith("\n");
      text = before + (separate ? "\n" : "") + text;
    }
    Exception failure;
    if (!Attempt(() => field.SetValue(text), out failure)) throw new Problem("o programa não aceitou o texto e pode ter aberto um aviso.");
    if (failure != null) return false;
    try {
      Thread.Sleep(60);
      return Lines(field.Current.Value).TrimEnd('\n') == text.TrimEnd('\n');
    } catch (InvalidOperationException) {
      return false;
    }
  }

  /// <summary>The text of a field, or null when the program does not tell.</summary>
  static string Shown(AutomationElement element) {
    object pattern;
    try {
      if (element == null || element.Current.IsPassword || !element.TryGetCurrentPattern(ValuePattern.Pattern, out pattern)) return null;
      return ((ValuePattern)pattern).Current.Value;
    } catch (ElementNotAvailableException) {
      return null;
    }
  }

  static bool SetNumber(RangeValuePattern range, string text) {
    double number;
    if (!double.TryParse(text.Trim().TrimEnd('%').Replace(',', '.'), NumberStyles.Float, CultureInfo.InvariantCulture, out number)) throw new Problem("esse controle só aceita números.");
    if (range.Current.IsReadOnly) return false;
    if (number < range.Current.Minimum || number > range.Current.Maximum) throw new Problem("esse controle vai de " + range.Current.Minimum + " a " + range.Current.Maximum + ".");
    try { range.SetValue(number); } catch (InvalidOperationException) { return false; }
    return true;
  }

  static string Lines(string text) {
    return text.Replace("\r\n", "\n").Replace('\r', '\n');
  }

  // Web pages pad their fields with spaces and non-breaking spaces.
  static string Tidy(string text) {
    return Regex.Replace(Lines(text ?? "").Replace('\u00A0', ' '), @"\s+", " ").Trim();
  }

  void Wait(Dictionary<string, object> step) {
    var wanted = Args.Text(step, "wait");
    // A number is a pause, but "1.776" may be a text to wait for.
    if (!(step["wait"] is string)) {
      Thread.Sleep((int)(Math.Min(10, Convert.ToDouble(step["wait"], CultureInfo.InvariantCulture)) * 1000));
      return;
    }
    var timeout = Args.Number(step, "timeout", WaitMs / 1000) * 1000;
    var clock = Stopwatch.StartNew();
    for (;;) {
      Program.CheckCancelled();
      Follow();
      if (Args.Match(Native.TitleOf(Target().Handle), wanted) > 0) break;
      // Something below the visible part counts too, but what is on the screen is a better proof.
      // Text still sitting in a field is not proof that the action worked.
      if (Reader.Candidates(Target(), wanted, false, false).Any(item => item.Type != ControlType.Edit && item.Type != ControlType.ComboBox && !Reader.InsideField(item.Element) && (!item.Hidden || clock.ElapsedMilliseconds > 1500))) break;
      if (clock.ElapsedMilliseconds > timeout) throw new Problem("\"" + wanted + "\" não apareceu em " + timeout / 1000 + " segundos.");
      Thread.Sleep(200);
    }
    done.Add("vi \"" + wanted + "\"");
  }

  void Scroll(Dictionary<string, object> step) {
    var direction = Args.Text(step, "scroll");
    Desktop.Activate(Target());
    var area = Native.AreaOf(Target().Handle);
    var pages = Math.Max(1, Math.Min(20, Args.Number(step, "times", 1)));
    Input.Wheel((area.Left + area.Right) / 2, (area.Top + area.Bottom) / 2, (direction == "up" ? 5 : -5) * pages);
    Thread.Sleep(250);
    done.Add("rolei a janela");
  }
}

// ---- Spotify ----

/// <summary>Searches, plays the first good result and waits for it to start.</summary>
static class Spotify {
  static readonly string[] PlayWords = { "Tocar ", "Play ", "Reproducir " };
  static readonly string[] PauseWords = { "Pausar ", "Pause " };
  static readonly HashSet<string> Small = new HashSet<string> { "a", "o", "e", "da", "de", "do", "das", "dos", "the", "of", "by" };

  static HashSet<string> Words(string text) {
    return new HashSet<string>(Args.Plain(text).Split(' ').Where(word => word.Length > 0 && !Small.Contains(word)));
  }

  // "Song - Remastered 2011" and "Song (feat. Someone)" are still that song.
  static string Core(string name) {
    var end = new[] { name.IndexOf(" - "), name.IndexOf(" ("), name.IndexOf(" [") }.Where(index => index > 0).DefaultIfEmpty(name.Length).Min();
    return name.Substring(0, end);
  }

  static string Song(Item item, string[] verbs) {
    var verb = item.Type == ControlType.Button ? verbs.FirstOrDefault(word => item.Name.StartsWith(word)) : null;
    return verb == null ? null : item.Name.Substring(verb.Length);
  }

  static bool Answers(string song, HashSet<string> wanted) {
    var core = Words(Core(song));
    var all = Words(song);
    return core.Count > 0 && (core.IsSubsetOf(wanted) || wanted.IsSubsetOf(all));
  }

  static Window Current() {
    return Desktop.All().FirstOrDefault(window => window.Process.Equals("Spotify", StringComparison.OrdinalIgnoreCase));
  }

  public static Window Play(string query) {
    var wanted = Words(query);
    if (wanted.Count == 0) throw new Problem("falta o nome da música.");
    var window = Current();
    var before = window == null ? "" : string.Join("|", Songs(window));
    Process.Start(new ProcessStartInfo("spotify:search:" + Uri.EscapeDataString(query)) { UseShellExecute = true });
    var clock = Stopwatch.StartNew();
    while (clock.ElapsedMilliseconds < (before.Length > 0 ? 9000 : 20000)) {
      Program.CheckCancelled();
      Thread.Sleep(200);
      window = Current();
      if (window == null) continue;
      Desktop.Restore(window);
      var items = Reader.Scan(window.Handle);
      // The results of the previous search stay on the screen for a moment.
      if (string.Join("|", Songs(items)) == before && clock.ElapsedMilliseconds < 2500) continue;
      foreach (var item in items) {
        var playing = Song(item, PauseWords);
        if (playing != null && Answers(playing, wanted)) return Fresh(window);
        var song = Song(item, PlayWords);
        if (song == null || !Answers(song, wanted)) continue;
        if (Press(item)) return Started(window, song);
        break;
      }
    }
    throw new Problem("não achei \"" + query + "\" no Spotify.");
  }

  static IEnumerable<string> Songs(Window window) {
    return Songs(Reader.Scan(window.Handle));
  }

  static IEnumerable<string> Songs(List<Item> items) {
    return items.Select(item => Song(item, PlayWords) ?? Song(item, PauseWords)).Where(song => song != null);
  }

  static bool Press(Item item) {
    try { return Routine.Invoke(item.Element); } catch (ElementNotAvailableException) { return false; }
  }

  static Window Fresh(Window window) {
    window.Title = Native.TitleOf(window.Handle);
    return window;
  }

  // While something plays, the title of the window is "Artist - Song".
  static Window Started(Window window, string song) {
    var words = Words(Core(song));
    var clock = Stopwatch.StartNew();
    while (clock.ElapsedMilliseconds < 6000) {
      Program.CheckCancelled();
      Fresh(window);
      if (window.Title.Contains(" - ") && (words.IsSubsetOf(Words(window.Title)) || clock.ElapsedMilliseconds > 3000)) return window;
      Thread.Sleep(150);
    }
    throw new Problem("cliquei em \"" + song + "\", mas a música não começou. Pode ser um anúncio ou outro aparelho tocando.");
  }
}

// ---- Real keyboard and mouse ----

static class Input {
  static readonly Dictionary<string, ushort> Keys = new Dictionary<string, ushort> {
    { "enter", 0x0D }, { "return", 0x0D }, { "esc", 0x1B }, { "escape", 0x1B }, { "tab", 0x09 }, { "space", 0x20 }, { "espaco", 0x20 },
    { "backspace", 0x08 }, { "delete", 0x2E }, { "del", 0x2E }, { "insert", 0x2D }, { "home", 0x24 }, { "end", 0x23 },
    { "pageup", 0x21 }, { "pagedown", 0x22 }, { "up", 0x26 }, { "down", 0x28 }, { "left", 0x25 }, { "right", 0x27 },
    { "arrowup", 0x26 }, { "arrowdown", 0x28 }, { "arrowleft", 0x25 }, { "arrowright", 0x27 }, { "printscreen", 0x2C },
    { "ctrl", 0x11 }, { "control", 0x11 }, { "shift", 0x10 }, { "alt", 0x12 }, { "win", 0x5B }, { "meta", 0x5B },
    { "playpause", 0xB3 }, { "next", 0xB0 }, { "previous", 0xB1 }, { "stop", 0xB2 }, { "volumemute", 0xAD }, { "volumedown", 0xAE }, { "volumeup", 0xAF },
  };
  static readonly HashSet<ushort> Extended = new HashSet<ushort> { 0x2E, 0x2D, 0x24, 0x23, 0x21, 0x22, 0x26, 0x28, 0x25, 0x27, 0x5B, 0xB3, 0xB0, 0xB1, 0xB2, 0xAD, 0xAE, 0xAF };

  public static bool IsGlobal(string key) {
    ushort code;
    return Keys.TryGetValue((key ?? "").Trim().ToLowerInvariant(), out code) && code >= 0xAD && code <= 0xB3;
  }

  static void Send(params Native.INPUT[] inputs) {
    Native.SendInput((uint)inputs.Length, inputs, Marshal.SizeOf(typeof(Native.INPUT)));
  }

  static Native.INPUT Key(ushort code, bool up) {
    var input = new Native.INPUT { type = 1 };
    input.data.key = new Native.KEYBDINPUT { vk = code, scan = (ushort)Native.MapVirtualKey(code, 0), flags = (up ? 2u : 0) | (Extended.Contains(code) ? 1u : 0) };
    return input;
  }

  public static void Tap(ushort code) {
    Send(Key(code, false), Key(code, true));
  }

  public static void Press(string combination) {
    // "ctrl++" is ctrl with the plus key.
    var parts = (combination ?? "").ToLowerInvariant().Replace(" ", "").Replace("++", "+plus").Split(new[] { '+' }, StringSplitOptions.RemoveEmptyEntries);
    var codes = new List<ushort>();
    foreach (var part in parts) {
      ushort code;
      int number;
      if (Keys.TryGetValue(part, out code)) codes.Add(code);
      else if (part.Length > 1 && part[0] == 'f' && int.TryParse(part.Substring(1), out number) && number >= 1 && number <= 24) codes.Add((ushort)(0x6F + number));
      else if (part == "plus" || part.Length == 1) {
        var scan = Native.VkKeyScan(part == "plus" ? '+' : part[0]);
        if (scan == -1) throw new Problem("Tecla desconhecida: " + part);
        if ((scan & 0x100) != 0) codes.Add(0x10);
        codes.Add((ushort)(scan & 0xFF));
      } else throw new Problem("Tecla desconhecida: " + part);
    }
    if (codes.Count == 0) throw new Problem("Falta a tecla.");
    if (codes.Contains(0x1B)) AbortWatch.QuietEscMs(600);
    foreach (var code in codes) Send(Key(code, false));
    Thread.Sleep(20);
    foreach (var code in codes.AsEnumerable().Reverse()) Send(Key(code, true));
    Thread.Sleep(10);
  }

  /// <summary>
  /// Pastes long texts and types short ones. The Notepad of Windows 11 loses letters
  /// that arrive in less than two ticks of the clock (31 ms), so typing is slow.
  /// </summary>
  public static void Write(string text, bool real) {
    text = text.Replace("\r\n", "\n");
    if (!real && text.Length > 16) {
      Paste.Text(text);
      return;
    }
    var window = Native.GetForegroundWindow();
    foreach (var letter in text) {
      Program.CheckCancelled();
      if (Native.GetForegroundWindow() != window) throw new Problem("outra janela veio para a frente enquanto eu escrevia, então parei.");
      Send(letter == '\n' ? Key(0x0D, false) : Letter(letter, false));
      Thread.Sleep(10);
      Send(letter == '\n' ? Key(0x0D, true) : Letter(letter, true));
      Thread.Sleep(10);
    }
  }

  static Native.INPUT Letter(char letter, bool up) {
    var input = new Native.INPUT { type = 1 };
    input.data.key = new Native.KEYBDINPUT { scan = letter, flags = 4u | (up ? 2u : 0) };
    return input;
  }

  static Native.INPUT Mouse(uint flags, int data) {
    var input = new Native.INPUT { type = 0 };
    input.data.mouse = new Native.MOUSEINPUT { flags = flags, data = data };
    return input;
  }

  public static void Click(int x, int y, int times, bool right) {
    Native.POINT before;
    Native.GetCursorPos(out before);
    Native.SetCursorPos(x, y);
    Thread.Sleep(40);
    for (var i = 0; i < times; i++) {
      Send(Mouse(right ? 0x08u : 0x02u, 0), Mouse(right ? 0x10u : 0x04u, 0));
      Thread.Sleep(50);
    }
    // Leaves the mouse where the person had it.
    Native.SetCursorPos(before.X, before.Y);
  }

  public static void Drag(int x1, int y1, int x2, int y2) {
    Native.POINT before;
    Native.GetCursorPos(out before);
    Native.SetCursorPos(x1, y1);
    Thread.Sleep(40);
    Send(Mouse(0x02u, 0));
    Thread.Sleep(40);
    const int steps = 18;
    for (var i = 1; i <= steps; i++) {
      Program.CheckCancelled();
      var nx = x1 + (x2 - x1) * i / steps;
      var ny = y1 + (y2 - y1) * i / steps;
      Native.SetCursorPos(nx, ny);
      Thread.Sleep(14);
    }
    Send(Mouse(0x04u, 0));
    Thread.Sleep(40);
    Native.SetCursorPos(before.X, before.Y);
  }

  public static void Wheel(int x, int y, int notches) {
    Native.POINT before;
    Native.GetCursorPos(out before);
    Native.SetCursorPos(x, y);
    Thread.Sleep(30);
    for (var i = 0; i < Math.Abs(notches); i++) {
      Send(Mouse(0x0800, notches > 0 ? 120 : -120));
      Thread.Sleep(15);
    }
    Native.SetCursorPos(before.X, before.Y);
  }
}

/// <summary>Writes through the clipboard and gives back what the person had in it.</summary>
static class Paste {
  static readonly string[] Kept = {
    Forms.DataFormats.UnicodeText, Forms.DataFormats.Html, Forms.DataFormats.Rtf, Forms.DataFormats.Bitmap, Forms.DataFormats.FileDrop, "PNG",
  };
  static Forms.DataObject saved;
  static uint mine;
  static Timer giveBack;

  static void OnClipboardThread(Action action) {
    Exception failure = null;
    var thread = new Thread(() => { try { action(); } catch (Exception err) { failure = err; } }) { IsBackground = true };
    thread.SetApartmentState(ApartmentState.STA);
    thread.Start();
    if (!thread.Join(4000) || failure != null) throw new Problem("a área de transferência está ocupada por outro programa. Repita com real: true.");
  }

  static Forms.DataObject Copy() {
    var current = Forms.Clipboard.GetDataObject();
    var copy = new Forms.DataObject();
    if (current == null) return copy;
    foreach (var format in Kept.Where(format => current.GetDataPresent(format))) {
      var data = current.GetData(format);
      if (data != null) copy.SetData(format, data);
    }
    return copy;
  }

  public static void Text(string text) {
    OnClipboardThread(() => {
      if (Native.GetClipboardSequenceNumber() != mine) saved = Copy();
      var data = new Forms.DataObject();
      data.SetText(text.Replace("\n", "\r\n"), Forms.TextDataFormat.UnicodeText);
      // Keeps it out of the history of Windows + V.
      data.SetData("ExcludeClipboardContentFromMonitorProcessing", new MemoryStream(new byte[4]));
      Forms.Clipboard.SetDataObject(data, true, 10, 50);
      mine = Native.GetClipboardSequenceNumber();
    });
    Input.Press("ctrl+v");
    Thread.Sleep(150);
    var number = mine;
    // Some programs take a while to read it. If anything else was copied, it stays.
    giveBack = new Timer(_ => {
      try {
        OnClipboardThread(() => {
          if (Native.GetClipboardSequenceNumber() != number) return;
          if (saved != null && saved.GetFormats().Length > 0) Forms.Clipboard.SetDataObject(saved, true, 10, 50);
          else Forms.Clipboard.Clear();
        });
      } catch (Problem) { }
    }, null, 1500, Timeout.Infinite);
  }
}

// ---- Media ----

/// <summary>The same controls that Windows shows next to the volume. They know what is really playing.</summary>
static class Media {
  static T Wait<T>(IAsyncOperation<T> operation) {
    for (var i = 0; operation.Status == AsyncStatus.Started; i++) {
      if (i > 400) throw new Problem("o controle de mídia do Windows não respondeu.");
      Thread.Sleep(10);
    }
    return operation.GetResults();
  }

  static bool IsPlaying(MediaSession session) {
    var info = session.GetPlaybackInfo();
    return info != null && info.PlaybackStatus == GlobalSystemMediaTransportControlsSessionPlaybackStatus.Playing;
  }

  /// <summary>Answers "done", "already" (nothing to change) or "none" (no player).</summary>
  public static string Run(string want) {
    var manager = Wait(GlobalSystemMediaTransportControlsSessionManager.RequestAsync());
    var sessions = manager.GetSessions().ToList();
    var playing = sessions.Where(IsPlaying).ToList();
    var target = playing.FirstOrDefault() ?? manager.GetCurrentSession() ?? sessions.FirstOrDefault();
    if (target == null) return "none";
    switch (want) {
      case "pause":
        if (playing.Count == 0) return "already";
        return playing.Select(session => Wait(session.TryPauseAsync())).ToList().Any(done => done) ? "done" : "none";
      case "play":
        if (playing.Count > 0) return "already";
        return Wait(target.TryPlayAsync()) ? "done" : "none";
      case "next":
        return Wait(target.TrySkipNextAsync()) ? "done" : "none";
      case "previous":
        return Wait(target.TrySkipPreviousAsync()) ? "done" : "none";
    }
    throw new Problem("use media com play, pause, next ou previous.");
  }
}

// ---- Volume ----

static class Audio {
  [ComImport, Guid("BCDE0395-E52F-467C-8E3D-C4579291692E")]
  class DeviceEnumerator { }

  [ComImport, Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IDeviceEnumerator {
    int EnumAudioEndpoints(int flow, int mask, out IntPtr devices);
    int GetDefaultAudioEndpoint(int flow, int role, out IDevice device);
  }

  [ComImport, Guid("D666063F-1587-4E43-81F1-B948E807363F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IDevice {
    int Activate(ref Guid id, int context, IntPtr parameters, [MarshalAs(UnmanagedType.IUnknown)] out object instance);
  }

  [ComImport, Guid("5CDF2C82-841E-4546-9722-0CF74078229A"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IEndpointVolume {
    int RegisterControlChangeNotify(IntPtr notify);
    int UnregisterControlChangeNotify(IntPtr notify);
    int GetChannelCount(out int count);
    int SetMasterVolumeLevel(float level, ref Guid context);
    int SetMasterVolumeLevelScalar(float level, ref Guid context);
    int GetMasterVolumeLevel(out float level);
    int GetMasterVolumeLevelScalar(out float level);
    int SetChannelVolumeLevel(int channel, float level, ref Guid context);
    int SetChannelVolumeLevelScalar(int channel, float level, ref Guid context);
    int GetChannelVolumeLevel(int channel, out float level);
    int GetChannelVolumeLevelScalar(int channel, out float level);
    int SetMute([MarshalAs(UnmanagedType.Bool)] bool mute, ref Guid context);
    int GetMute([MarshalAs(UnmanagedType.Bool)] out bool mute);
  }

  static object Open(Type type) {
    IDevice device;
    if (((IDeviceEnumerator)new DeviceEnumerator()).GetDefaultAudioEndpoint(0, 1, out device) != 0) throw new Problem("Não há saída de som.");
    var id = type.GUID;
    object instance;
    Marshal.ThrowExceptionForHR(device.Activate(ref id, 23, IntPtr.Zero, out instance));
    return instance;
  }

  /// <summary>"40" is a level, and "+10" or "-10" changes the current one.</summary>
  public static object Set(string wanted) {
    int number;
    wanted = (wanted ?? "").Trim().TrimEnd('%');
    if (!int.TryParse(wanted, NumberStyles.AllowLeadingSign, CultureInfo.InvariantCulture, out number)) throw new Problem("o volume precisa ser um número, como 40 ou +10.");
    var relative = wanted.StartsWith("+") || wanted.StartsWith("-");
    return Volume(new Dictionary<string, object> { { relative ? "change" : "set", number } })["level"];
  }

  public static Dictionary<string, object> Volume(Dictionary<string, object> request) {
    var volume = (IEndpointVolume)Open(typeof(IEndpointVolume));
    var none = Guid.Empty;
    float level;
    bool mute;
    volume.GetMasterVolumeLevelScalar(out level);
    volume.GetMute(out mute);
    if (request.ContainsKey("set") || request.ContainsKey("change")) {
      var wanted = request.ContainsKey("set") ? Args.Number(request, "set", 50) / 100f : level + Args.Number(request, "change", 0) / 100f;
      level = Math.Max(0, Math.Min(1, wanted));
      volume.SetMasterVolumeLevelScalar(level, ref none);
      if (level > 0 && mute) volume.SetMute(mute = false, ref none);
    }
    if (request.ContainsKey("mute")) volume.SetMute(mute = Args.Flag(request, "mute"), ref none);
    return new Dictionary<string, object> { { "level", (int)Math.Round(level * 100) }, { "mute", mute } };
  }
}

// ---- Pilot Safety Abort Watch (Esc x2 & Mouse-Move Abort, ported from OpenUltron) ----

class AbortWatch : IDisposable {
  const int MovedPx = 55;
  static long quietEscUntil;
  volatile bool running = true;
  readonly Thread escThread;
  Native.POINT expected;

  public static void QuietEscMs(int ms) {
    Interlocked.Exchange(ref quietEscUntil, Environment.TickCount + ms);
  }

  public AbortWatch() {
    Native.GetCursorPos(out expected);
    // Clear any stale key transition
    Native.GetAsyncKeyState(0x1B);
    escThread = new Thread(WatchEsc) { IsBackground = true };
    escThread.Start();
  }

  void WatchEsc() {
    var down = false;
    var lastTap = 0L;
    while (running) {
      Thread.Sleep(25);
      var pressed = (Native.GetAsyncKeyState(0x1B) & 0x8000) != 0;
      if (pressed && !down) {
        var now = Environment.TickCount;
        var quiet = Interlocked.Read(ref quietEscUntil);
        if (now > quiet) {
          if (lastTap > 0 && unchecked(now - lastTap) <= 1000) {
            Program.Cancel("Esc duas vezes — parei tudo.");
            return;
          }
          lastTap = now;
        }
      }
      down = pressed;
    }
  }

  public void SyncMouse() {
    Native.GetCursorPos(out expected);
  }

  public void CheckMouseMoved() {
    Native.POINT cur;
    Native.GetCursorPos(out cur);
    var dist = Math.Abs(cur.X - expected.X) + Math.Abs(cur.Y - expected.Y);
    if (dist > MovedPx) {
      Program.Cancel("Você moveu o mouse, então parei.");
      Program.CheckCancelled();
    }
  }

  public void Dispose() {
    running = false;
  }
}

// ---- Native Screenshot, Numbered Visual Tags & Coordinate Clicks ----

static class ScreenShot {
  public static Dictionary<string, object> Capture(Dictionary<string, object> request) {
    var app = Args.Text(request, "app");
    var tagged = Args.Flag(request, "tagged");
    var scale = Math.Max(1, Math.Min(2, Args.Number(request, "scale", 1)));
    var checkPwd = !request.ContainsKey("skipPasswordCheck") || !Args.Flag(request, "skipPasswordCheck");

    Window window = null;
    Native.RECT rect;
    if (!string.IsNullOrEmpty(app)) {
      window = Desktop.Find(app);
      Desktop.Restore(window);
      if (Program.GuardPasswords && checkPwd && Reader.HasPassword(window)) {
        throw new Problem("Bloqueado por segurança: esta janela está exibindo um campo de senha.");
      }
      Desktop.Activate(window);
      Thread.Sleep(120);
      rect = Native.AreaOf(window.Handle);
    } else {
      var monitor = Args.Number(request, "monitor", 0);
      var screens = Forms.Screen.AllScreens;
      var bounds = (monitor >= 1 && monitor <= screens.Length) ? screens[monitor - 1].Bounds : Forms.Screen.PrimaryScreen.Bounds;
      rect = new Native.RECT { Left = bounds.Left, Top = bounds.Top, Right = bounds.Right, Bottom = bounds.Bottom };
    }

    var w = Math.Max(1, rect.Right - rect.Left);
    var h = Math.Max(1, rect.Bottom - rect.Top);
    List<Dictionary<string, object>> tags = null;

    using (var raw = new Bitmap(w, h, PixelFormat.Format32bppArgb)) {
      using (var g = Graphics.FromImage(raw)) {
        g.CopyFromScreen(rect.Left, rect.Top, 0, 0, new System.Drawing.Size(w, h), CopyPixelOperation.SourceCopy);
      }

      Bitmap finalBmp = raw;
      var ownsFinal = false;
      if (scale > 1 && w * scale <= 4000 && h * scale <= 4000) {
        finalBmp = new Bitmap(w * scale, h * scale, PixelFormat.Format32bppArgb);
        ownsFinal = true;
        using (var g = Graphics.FromImage(finalBmp)) {
          g.InterpolationMode = InterpolationMode.HighQualityBicubic;
          g.DrawImage(raw, 0, 0, w * scale, h * scale);
        }
      }

      try {
        if (tagged && window != null) {
          tags = Reader.ClickableBoxes(window, 120);
          using (var g = Graphics.FromImage(finalBmp))
          using (var font = new Font("Segoe UI", 9 * scale, System.Drawing.FontStyle.Bold))
          using (var bg = new SolidBrush(Color.FromArgb(220, 220, 24, 24)))
          using (var fg = new SolidBrush(Color.White))
          using (var pen = new Pen(Color.FromArgb(200, 235, 45, 45), 1.5f * scale)) {
            g.SmoothingMode = SmoothingMode.AntiAlias;
            foreach (var box in tags) {
              var bx = ((int)box["x"] - rect.Left) * scale;
              var by = ((int)box["y"] - rect.Top) * scale;
              var bw = (int)box["w"] * scale;
              var bh = (int)box["h"] * scale;
              var num = Convert.ToString(box["tag"], CultureInfo.InvariantCulture);
              g.DrawRectangle(pen, bx, by, Math.Max(4, bw), Math.Max(4, bh));
              var sz = g.MeasureString(num, font);
              var lx = Math.Max(0, Math.Min(finalBmp.Width - (int)sz.Width - 4, bx));
              var ly = Math.Max(0, Math.Min(finalBmp.Height - (int)sz.Height - 2, by));
              g.FillRectangle(bg, lx, ly, sz.Width + 2, sz.Height);
              g.DrawString(num, font, fg, lx + 1, ly);
            }
          }
        }

        using (var ms = new MemoryStream()) {
          finalBmp.Save(ms, ImageFormat.Png);
          var result = new Dictionary<string, object> {
            { "image", Convert.ToBase64String(ms.ToArray()) },
            { "mimeType", "image/png" },
            { "left", rect.Left },
            { "top", rect.Top },
            { "width", w },
            { "height", h },
            { "scale", scale },
          };
          if (tags != null) result["tags"] = tags;
          return result;
        }
      } finally {
        if (ownsFinal) finalBmp.Dispose();
      }
    }
  }

  public static string ClickAt(Dictionary<string, object> request) {
    var app = Args.Text(request, "app");
    var action = Args.Text(request, "action") ?? "click";
    var x = Args.Number(request, "x", 0);
    var y = Args.Number(request, "y", 0);
    var label = Args.Text(request, "label") ?? ("(" + x + "," + y + ")");
    if (!string.IsNullOrEmpty(app)) Desktop.Activate(Desktop.Find(app));
    Program.EmitEvent("pilot", new Dictionary<string, object> {
      { "phase", "target" },
      { "verb", action },
      { "label", Args.Clip(label, 40) },
      { "x", x },
      { "y", y },
      { "rect", new Dictionary<string, object> { { "x", x - 20 }, { "y", y - 14 }, { "w", 40 }, { "h", 28 } } },
    });
    if (action == "drag") {
      Input.Drag(x, y, Args.Number(request, "to_x", x), Args.Number(request, "to_y", y));
    } else {
      Input.Click(x, y, action == "double" ? 2 : 1, action == "right");
    }
    Thread.Sleep(150);
    Program.EmitEvent("pilot", new Dictionary<string, object> { { "phase", "done" }, { "label", label } });
    return "Feito.";
  }
}

static class Native {
  public delegate bool WindowVisitor(IntPtr handle, IntPtr data);

  [StructLayout(LayoutKind.Sequential)]
  public struct POINT { public int X, Y; }
  [StructLayout(LayoutKind.Sequential)]
  public struct RECT { public int Left, Top, Right, Bottom; }
  [StructLayout(LayoutKind.Sequential)]
  public struct MOUSEINPUT { public int x, y, data; public uint flags, time; public IntPtr extra; }
  [StructLayout(LayoutKind.Sequential)]
  public struct KEYBDINPUT { public ushort vk, scan; public uint flags, time; public IntPtr extra; }
  [StructLayout(LayoutKind.Explicit)]
  public struct INPUTDATA { [FieldOffset(0)] public MOUSEINPUT mouse; [FieldOffset(0)] public KEYBDINPUT key; }
  [StructLayout(LayoutKind.Sequential)]
  public struct INPUT { public uint type; public INPUTDATA data; }

  [StructLayout(LayoutKind.Sequential)]
  public struct GUITHREADINFO { public int size, flags; public IntPtr active, focus, capture, menu, move, caret; public RECT area; }

  [StructLayout(LayoutKind.Sequential)]
  public struct LASTINPUTINFO { public uint cbSize; public uint dwTime; }

  [DllImport("user32.dll")] public static extern bool LockWorkStation();
  [DllImport("user32.dll")] public static extern short GetAsyncKeyState(int vKey);
  [DllImport("user32.dll")] public static extern bool GetLastInputInfo(ref LASTINPUTINFO info);
  [DllImport("user32.dll")] public static extern bool GetGUIThreadInfo(uint thread, ref GUITHREADINFO info);
  [DllImport("user32.dll")] public static extern IntPtr SetFocus(IntPtr handle);
  [DllImport("user32.dll")] public static extern bool SetProcessDpiAwarenessContext(IntPtr value);
  [DllImport("user32.dll")] public static extern bool EnumWindows(WindowVisitor visitor, IntPtr data);
  [DllImport("user32.dll")] public static extern bool EnumChildWindows(IntPtr parent, WindowVisitor visitor, IntPtr data);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr handle);
  [DllImport("user32.dll")] public static extern bool IsWindow(IntPtr handle);
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr handle);
  [DllImport("user32.dll")] public static extern int GetWindowLong(IntPtr handle, int index);
  [DllImport("user32.dll")] public static extern IntPtr GetWindow(IntPtr handle, uint command);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr handle);
  [DllImport("user32.dll")] public static extern bool BringWindowToTop(IntPtr handle);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr handle, int command);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr handle, out RECT area);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr handle, out uint pid);
  [DllImport("user32.dll")] public static extern bool AttachThreadInput(uint from, uint to, bool attach);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr handle, StringBuilder text, int max);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr handle, StringBuilder text, int max);
  [DllImport("user32.dll")] public static extern uint SendInput(uint count, INPUT[] inputs, int size);
  [DllImport("user32.dll")] public static extern uint MapVirtualKey(uint code, uint type);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern short VkKeyScan(char letter);
  [DllImport("user32.dll")] public static extern uint GetClipboardSequenceNumber();
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] public static extern bool GetCursorPos(out POINT point);
  [DllImport("kernel32.dll")] public static extern uint GetCurrentThreadId();
  [DllImport("dwmapi.dll")] public static extern int DwmGetWindowAttribute(IntPtr handle, int attribute, out int value, int size);

  public static string TitleOf(IntPtr handle) {
    var text = new StringBuilder(512);
    GetWindowText(handle, text, text.Capacity);
    return text.ToString();
  }

  public static string ClassOf(IntPtr handle) {
    var text = new StringBuilder(256);
    GetClassName(handle, text, text.Capacity);
    return text.ToString();
  }

  public static RECT AreaOf(IntPtr handle) {
    RECT area;
    GetWindowRect(handle, out area);
    return area;
  }

  public static bool HasSize(IntPtr handle) {
    var area = AreaOf(handle);
    return area.Right - area.Left > 8 && area.Bottom - area.Top > 8;
  }
}
