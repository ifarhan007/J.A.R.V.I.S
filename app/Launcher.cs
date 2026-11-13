// JARVIS.exe — the thing you double-click, and the icon in the tray.
//
// It runs scripts\app.mjs with Node, hidden, and talks to it over its input
// and output: "ready" when JARVIS is up, "closed" when his window is closed,
// and back the other way "open" and "quit". It stays in the notification
// area for as long as JARVIS is running, so that:
//
//   - closing the window only hides him; he is still listening for the phone,
//     still holding reminders, and comes back instantly;
//   - Ctrl+Alt+J, from anywhere, brings his window forward (or hides it if it
//     is already in front);
//   - Quit, on the tray icon's menu, is what really stops him.
//
// Only one copy runs. A second double-click tells the first to show the
// window and then goes away.
//
// Built by app\build.ps1 with the C# compiler that ships with Windows.

using System;
using System.ComponentModel;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Windows.Forms;

static class Launcher
{
    const string HOTKEY_TEXT = "Ctrl+Alt+J";

    [STAThread]
    static void Main()
    {
        bool first;
        using (var only = new Mutex(true, "Local\\JARVIS-Tray", out first))
        using (var showSignal = new EventWaitHandle(false, EventResetMode.AutoReset, "Local\\JARVIS-Show"))
        {
            if (!first)
            {
                // Already running: ask that copy to show the window.
                showSignal.Set();
                return;
            }
            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);
            string home = Path.GetDirectoryName(Application.ExecutablePath);
            if (!File.Exists(Path.Combine(home, "scripts", "app.mjs")))
            {
                MessageBox.Show("JARVIS.exe has to stay in the jarvis folder, next to the \"scripts\" folder.",
                    "J.A.R.V.I.S.", MessageBoxButtons.OK, MessageBoxIcon.Warning);
                return;
            }
            Application.Run(new Tray(home, showSignal));
        }
    }

    static string LogPath()
    {
        return Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "JARVIS", "jarvis.log");
    }

    /* ------------------------------------------------------------- windows */

    delegate bool EnumProc(IntPtr h, IntPtr l);
    [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc p, IntPtr l);
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr h, StringBuilder s, int n);
    [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr h);
    [DllImport("user32.dll")] static extern bool ShowWindow(IntPtr h, int c);
    [DllImport("user32.dll")] static extern bool IsIconic(IntPtr h);
    [DllImport("user32.dll")] static extern void keybd_event(byte vk, byte scan, uint flags, UIntPtr extra);
    [DllImport("user32.dll")] static extern bool RegisterHotKey(IntPtr h, int id, uint mods, uint vk);
    [DllImport("user32.dll")] static extern bool UnregisterHotKey(IntPtr h, int id);

    /** JARVIS's own browser window: titled for him, drawn by Chrome or Edge. */
    static IntPtr FindJarvisWindow()
    {
        IntPtr found = IntPtr.Zero;
        EnumWindows(delegate (IntPtr h, IntPtr l)
        {
            if (!IsWindowVisible(h)) return true;
            var title = new StringBuilder(256);
            GetWindowText(h, title, 256);
            if (!title.ToString().StartsWith("J.A.R.V.I.S.")) return true;
            var cls = new StringBuilder(128);
            GetClassName(h, cls, 128);
            if (!cls.ToString().StartsWith("Chrome_WidgetWin")) return true;
            found = h;
            return false;
        }, IntPtr.Zero);
        return found;
    }

    static void BringForward(IntPtr h)
    {
        if (IsIconic(h)) ShowWindow(h, 9);
        // Windows lets a program bring a window forward only if it has just had
        // input. A tap of Alt counts and does nothing else.
        keybd_event(0x12, 0, 0, UIntPtr.Zero);
        SetForegroundWindow(h);
        keybd_event(0x12, 0, 2, UIntPtr.Zero);
    }

    /* ---------------------------------------------------------------- tray */

    sealed class Tray : Form
    {
        readonly string home;
        readonly NotifyIcon icon = new NotifyIcon();
        readonly ToolStripMenuItem openItem;
        Process node;
        Splash splash;
        bool ready, quitting, toldAboutTray, hotkey;

        public Tray(string home, EventWaitHandle showSignal)
        {
            this.home = home;
            // An invisible window: it exists to receive the hotkey and to run
            // the tray icon's message loop.
            ShowInTaskbar = false;
            WindowState = FormWindowState.Minimized;
            FormBorderStyle = FormBorderStyle.FixedToolWindow;
            Opacity = 0;

            var menu = new ContextMenuStrip();
            openItem = new ToolStripMenuItem("Open J.A.R.V.I.S.", null, delegate { ShowJarvis(); });
            openItem.ShortcutKeyDisplayString = HOTKEY_TEXT;
            openItem.Font = new Font(openItem.Font, FontStyle.Bold);
            menu.Items.Add(openItem);
            menu.Items.Add(new ToolStripMenuItem("Restart", null, delegate { Restart(); }));
            menu.Items.Add(new ToolStripMenuItem("Open log", null, delegate
            {
                try { Process.Start("notepad.exe", "\"" + LogPath() + "\""); } catch { }
            }));
            menu.Items.Add(new ToolStripSeparator());
            menu.Items.Add(new ToolStripMenuItem("Quit J.A.R.V.I.S.", null, delegate { Quit(); }));

            icon.Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath);
            icon.Text = "J.A.R.V.I.S. — starting";
            icon.ContextMenuStrip = menu;
            icon.DoubleClick += delegate { ShowJarvis(); };
            icon.MouseClick += delegate (object s, MouseEventArgs e) { if (e.Button == MouseButtons.Left) ShowJarvis(); };
            icon.Visible = true;

            // A second double-click on JARVIS.exe arrives here.
            ThreadPool.RegisterWaitForSingleObject(showSignal, delegate
            {
                try { BeginInvoke((MethodInvoker)delegate { ShowJarvis(); }); } catch { }
            }, null, -1, false);

            StartNode();
        }

        protected override void SetVisibleCore(bool value)
        {
            // Never actually show this form; it only needs a window handle.
            if (!IsHandleCreated) CreateHandle();
            base.SetVisibleCore(false);
        }

        protected override void OnHandleCreated(EventArgs e)
        {
            base.OnHandleCreated(e);
            // MOD_ALT | MOD_CONTROL | MOD_NOREPEAT, the J key.
            hotkey = RegisterHotKey(Handle, 1, 0x0001 | 0x0002 | 0x4000, (uint)Keys.J);
        }

        protected override void WndProc(ref Message m)
        {
            if (m.Msg == 0x0312 && m.WParam.ToInt32() == 1) Toggle();
            base.WndProc(ref m);
        }

        void StartNode()
        {
            ready = false;
            splash = new Splash();
            splash.Show();
            try
            {
                var info = new ProcessStartInfo("node", "\"" + Path.Combine(home, "scripts", "app.mjs") + "\" --tray");
                info.WorkingDirectory = home;
                info.UseShellExecute = false;
                info.CreateNoWindow = true;
                info.RedirectStandardInput = true;
                info.RedirectStandardOutput = true;
                info.StandardOutputEncoding = Encoding.UTF8;
                node = Process.Start(info);
            }
            catch (Win32Exception)
            {
                splash.Close();
                MessageBox.Show("Node.js was not found on this computer.\nInstall it from https://nodejs.org and try again.",
                    "J.A.R.V.I.S.", MessageBoxButtons.OK, MessageBoxIcon.Warning);
                Exit();
                return;
            }
            var mine = node;
            new Thread(delegate () { Listen(mine); }) { IsBackground = true }.Start();
        }

        void Listen(Process p)
        {
            string line;
            try
            {
                while ((line = p.StandardOutput.ReadLine()) != null)
                {
                    string said = line.Trim();
                    BeginInvoke((MethodInvoker)delegate { Heard(said); });
                }
            }
            catch { }
            try { BeginInvoke((MethodInvoker)delegate { Gone(p); }); } catch { }
        }

        void Heard(string line)
        {
            if (line == "ready")
            {
                ready = true;
                if (splash != null) { splash.Close(); splash = null; }
                icon.Text = "J.A.R.V.I.S. — " + HOTKEY_TEXT + " to open";
                if (!hotkey)
                    icon.ShowBalloonTip(6000, "J.A.R.V.I.S.",
                        HOTKEY_TEXT + " is already used by another program, so the shortcut is off. Click this icon to open him.",
                        ToolTipIcon.Info);
            }
            else if (line == "closed" && !quitting && !toldAboutTray)
            {
                toldAboutTray = true;
                icon.ShowBalloonTip(6000, "J.A.R.V.I.S. is still running",
                    "Press " + HOTKEY_TEXT + " or click this icon to bring him back. Right-click it to quit.",
                    ToolTipIcon.Info);
            }
            else if (line == "failed")
            {
                if (splash != null) { splash.Close(); splash = null; }
            }
        }

        void Gone(Process p)
        {
            if (p != node) return;
            if (splash != null) { splash.Close(); splash = null; }
            if (quitting) { Exit(); return; }
            node = null;
            MessageBox.Show((ready ? "J.A.R.V.I.S. stopped unexpectedly." : "J.A.R.V.I.S. could not start.") +
                "\n\nWhat went wrong is written in:\n" + LogPath(),
                "J.A.R.V.I.S.", MessageBoxButtons.OK, MessageBoxIcon.Warning);
            Exit();
        }

        void Send(string command)
        {
            try { node.StandardInput.WriteLine(command); node.StandardInput.Flush(); } catch { }
        }

        void ShowJarvis()
        {
            if (node == null || !ready) return;
            IntPtr w = FindJarvisWindow();
            if (w != IntPtr.Zero) BringForward(w);
            else Send("open");
        }

        void Toggle()
        {
            if (node == null || !ready) return;
            IntPtr w = FindJarvisWindow();
            if (w != IntPtr.Zero && GetForegroundWindow() == w && !IsIconic(w)) ShowWindow(w, 6); // minimise
            else ShowJarvis();
        }

        void Restart()
        {
            if (node == null) return;
            var old = node;
            node = null;
            ready = false;
            try { old.StandardInput.WriteLine("quit"); old.StandardInput.Flush(); } catch { }
            if (!old.WaitForExit(8000)) try { old.Kill(); } catch { }
            StartNode();
        }

        void Quit()
        {
            quitting = true;
            if (node == null) { Exit(); return; }
            icon.Text = "J.A.R.V.I.S. — stopping";
            Send("quit");
            // If it does not go within a few seconds, it is not going to.
            var p = node;
            new Thread(delegate ()
            {
                if (!p.WaitForExit(8000)) try { p.Kill(); } catch { }
            }) { IsBackground = true }.Start();
        }

        void Exit()
        {
            if (hotkey) UnregisterHotKey(Handle, 1);
            icon.Visible = false;
            icon.Dispose();
            Application.Exit();
        }
    }

    /* -------------------------------------------------------------- splash */

    sealed class Splash : Form
    {
        readonly System.Windows.Forms.Timer tick = new System.Windows.Forms.Timer();
        int frame;

        public Splash()
        {
            FormBorderStyle = FormBorderStyle.None;
            StartPosition = FormStartPosition.CenterScreen;
            ClientSize = new Size(460, 220);
            BackColor = Color.FromArgb(1, 6, 12);
            ShowInTaskbar = true;
            Text = "Starting J.A.R.V.I.S.";
            TopMost = true;
            DoubleBuffered = true;
            Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath);
            tick.Interval = 120;
            tick.Tick += delegate { frame++; Invalidate(); };
            tick.Start();
        }

        protected override void OnFormClosed(FormClosedEventArgs e)
        {
            tick.Stop();
            base.OnFormClosed(e);
        }

        protected override void OnPaint(PaintEventArgs e)
        {
            var g = e.Graphics;
            g.SmoothingMode = SmoothingMode.AntiAlias;
            g.TextRenderingHint = System.Drawing.Text.TextRenderingHint.ClearTypeGridFit;
            var blue = Color.FromArgb(31, 182, 255);
            using (var edge = new Pen(Color.FromArgb(120, blue), 1f))
                g.DrawRectangle(edge, 0, 0, ClientSize.Width - 1, ClientSize.Height - 1);
            var ring = new Rectangle(40, 60, 100, 100);
            using (var dim = new Pen(Color.FromArgb(70, blue), 2f)) g.DrawEllipse(dim, ring);
            using (var lit = new Pen(blue, 3f) { StartCap = LineCap.Round, EndCap = LineCap.Round })
                g.DrawArc(lit, ring, (frame * 14) % 360, 90);
            using (var core = new SolidBrush(blue)) g.FillEllipse(core, 78, 98, 24, 24);
            using (var hot = new SolidBrush(Color.White)) g.FillEllipse(hot, 85, 105, 10, 10);
            using (var title = new Font("Segoe UI Semibold", 22f))
            using (var small = new Font("Segoe UI", 10f))
            using (var b = new SolidBrush(blue))
            using (var pale = new SolidBrush(Color.FromArgb(201, 238, 255)))
            {
                g.DrawString("J.A.R.V.I.S.", title, b, 168, 72);
                g.DrawString("Starting up" + new string('.', frame / 3 % 4), small, pale, 172, 120);
            }
        }
    }
}
