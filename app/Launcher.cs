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
// Boot mode (JARVIS.exe --boot): JARVIS is the whole screen of a Windows
// account, started at sign-in in place of the desktop and taskbar. There is
// no tray to sit in, so instead:
//
//   - if he stops, or cannot start, a recovery screen comes up rather than a
//     black screen: restart him, open File Explorer or Task Manager, sign
//     out, or switch the account back to the normal desktop;
//   - Ctrl+Alt+Shift+J brings that screen up at any time.
//
// "JARVIS.exe --boot-on" and "--boot-off" switch boot mode on and off for the
// Windows account that runs them, and ask first. Only that account changes.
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
using Microsoft.Win32;

static class Launcher
{
    const string HOTKEY_TEXT = "Ctrl+Alt+J";
    const string RESCUE_TEXT = "Ctrl+Alt+Shift+J";
    const string WINLOGON = @"Software\Microsoft\Windows NT\CurrentVersion\Winlogon";

    /** Started by Windows as this account's screen, in place of the desktop. */
    static bool Boot;

    [STAThread]
    static void Main(string[] args)
    {
        Application.EnableVisualStyles();
        Application.SetCompatibleTextRenderingDefault(false);
        foreach (var a in args)
        {
            if (a == "--boot-on") { BootOn(); return; }
            if (a == "--boot-off") { BootOff(true); return; }
            if (a == "--boot") Boot = true;
        }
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

    /* ----------------------------------------------------------- boot mode */

    /**
     * Make JARVIS this account's screen. Windows reads the per-account "Shell"
     * value at sign-in and starts it instead of the desktop and taskbar. It is
     * written for the signed-in account only; no other account changes.
     */
    static void BootOn()
    {
        string account = Environment.UserName;
        var answer = MessageBox.Show(
            "Make J.A.R.V.I.S. the screen of the Windows account \"" + account + "\"?\n\n" +
            "From the next sign-in, this account starts straight into J.A.R.V.I.S. instead of " +
            "the Windows desktop and taskbar. Other accounts on this PC do not change.\n\n" +
            "To get back: press " + RESCUE_TEXT + " in J.A.R.V.I.S. and choose " +
            "\"Back to the normal desktop\".",
            "J.A.R.V.I.S. boot mode", MessageBoxButtons.YesNo, MessageBoxIcon.Question, MessageBoxDefaultButton.Button2);
        if (answer != DialogResult.Yes) return;
        try
        {
            using (var key = Registry.CurrentUser.CreateSubKey(WINLOGON))
                key.SetValue("Shell", "\"" + Application.ExecutablePath + "\" --boot", RegistryValueKind.String);
        }
        catch (Exception e)
        {
            MessageBox.Show("Boot mode could not be switched on:\n" + e.Message, "J.A.R.V.I.S. boot mode",
                MessageBoxButtons.OK, MessageBoxIcon.Warning);
            return;
        }
        if (MessageBox.Show("Boot mode is on for \"" + account + "\". Sign out now so it takes effect?",
                "J.A.R.V.I.S. boot mode", MessageBoxButtons.YesNo, MessageBoxIcon.Information) == DialogResult.Yes)
            SignOut();
    }

    /** Give this account its normal desktop back. True if it was done. */
    static bool BootOff(bool ask)
    {
        if (ask && MessageBox.Show(
                "Give the Windows account \"" + Environment.UserName + "\" its normal desktop back?\n\n" +
                "J.A.R.V.I.S. stays installed; he just stops being the screen this account starts into.",
                "J.A.R.V.I.S. boot mode", MessageBoxButtons.YesNo, MessageBoxIcon.Question) != DialogResult.Yes)
            return false;
        try
        {
            using (var key = Registry.CurrentUser.OpenSubKey(WINLOGON, true))
                if (key != null) key.DeleteValue("Shell", false);
        }
        catch (Exception e)
        {
            MessageBox.Show("Boot mode could not be switched off:\n" + e.Message, "J.A.R.V.I.S. boot mode",
                MessageBoxButtons.OK, MessageBoxIcon.Warning);
            return false;
        }
        if (ask) MessageBox.Show("Done. The next time this account signs in, it gets the normal Windows desktop.",
            "J.A.R.V.I.S. boot mode", MessageBoxButtons.OK, MessageBoxIcon.Information);
        return true;
    }

    static void SignOut()
    {
        // Not forced: a program with unsaved work still gets to ask about it.
        try { Process.Start(new ProcessStartInfo("shutdown.exe", "/l") { UseShellExecute = false, CreateNoWindow = true }); } catch { }
    }

    static void Open(string file)
    {
        try { Process.Start(file); } catch { }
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
        Rescue rescue;
        bool ready, quitting, toldAboutTray, hotkey;
        /** The other Windows account JARVIS is already running on, if that is why he did not start. */
        string busyOwner;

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
            // In boot mode there is no taskbar, so no notification area to sit in.
            icon.Visible = !Boot;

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
            // MOD_SHIFT as well: the way out, in boot mode.
            if (Boot) RegisterHotKey(Handle, 2, 0x0001 | 0x0002 | 0x0004 | 0x4000, (uint)Keys.J);
        }

        protected override void WndProc(ref Message m)
        {
            if (m.Msg == 0x0312 && m.WParam.ToInt32() == 1) Toggle();
            if (m.Msg == 0x0312 && m.WParam.ToInt32() == 2) ShowRescue("What would you like to do?", node != null);
            base.WndProc(ref m);
        }

        /** The boot-mode way out. One at a time; a second request just brings it forward. */
        void ShowRescue(string message, bool running)
        {
            if (rescue != null && !rescue.IsDisposed)
            {
                rescue.Activate();
                return;
            }
            rescue = new Rescue(message, running);
            rescue.FormClosed += delegate
            {
                var choice = rescue.Choice;
                rescue = null;
                switch (choice)
                {
                    case "restart":
                        if (node == null) StartNode(); else Restart();
                        break;
                    case "explorer": Open("explorer.exe"); break;
                    case "taskmgr": Open("taskmgr.exe"); break;
                    case "signout": SignOut(); break;
                    case "normal":
                        if (BootOff(false)) SignOut();
                        break;
                }
                // Nothing chosen and nothing running: the screen would be
                // empty, so the way out stays up.
                if (choice == null && node == null) ShowRescue("J.A.R.V.I.S. is not running.", false);
            };
            rescue.Show();
            rescue.Activate();
        }

        void StartNode()
        {
            ready = false;
            splash = new Splash();
            splash.Show();
            try
            {
                busyOwner = null;
                var info = new ProcessStartInfo("node",
                    "\"" + Path.Combine(home, "scripts", "app.mjs") + "\" --tray" + (Boot ? " --boot" : ""));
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
                node = null;
                if (Boot)
                {
                    ShowRescue("Node.js was not found, so J.A.R.V.I.S. cannot start.", false);
                    return;
                }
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
            else if (line.StartsWith("busy "))
            {
                busyOwner = line.Substring(5).Trim();
            }
        }

        void Gone(Process p)
        {
            if (p != node) return;
            if (splash != null) { splash.Close(); splash = null; }
            if (quitting) { Exit(); return; }
            node = null;
            string busy = busyOwner == null ? null :
                "J.A.R.V.I.S. is still running on the Windows account \"" + busyOwner + "\", " +
                "and only one copy can run at a time.\n\nSign out of that account (or quit him from " +
                "its tray icon), then come back here and choose Restart J.A.R.V.I.S.";
            if (Boot)
            {
                ShowRescue(busy ?? (ready ? "J.A.R.V.I.S. stopped unexpectedly." : "J.A.R.V.I.S. could not start.") +
                    (busy == null ? "\nWhat went wrong is written in " + LogPath() : ""), false);
                return;
            }
            if (busy != null)
            {
                MessageBox.Show(busy.Replace("come back here and choose Restart J.A.R.V.I.S.", "open him again here."),
                    "J.A.R.V.I.S.", MessageBoxButtons.OK, MessageBoxIcon.Information);
                Exit();
                return;
            }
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

    /* -------------------------------------------------------------- rescue */

    /**
     * The way out of boot mode, and what shows instead of a black screen if
     * JARVIS stops. Each button names what it does; Choice says which was
     * pressed, or null if the window was just closed.
     */
    sealed class Rescue : Form
    {
        public string Choice;

        public Rescue(string message, bool running)
        {
            Text = "J.A.R.V.I.S.";
            FormBorderStyle = FormBorderStyle.FixedDialog;
            MaximizeBox = false;
            MinimizeBox = false;
            StartPosition = FormStartPosition.CenterScreen;
            TopMost = true;
            ShowInTaskbar = true;
            BackColor = Color.FromArgb(1, 6, 12);
            ForeColor = Color.FromArgb(201, 238, 255);
            Font = new Font("Segoe UI", 10.5f);
            Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath);
            AutoSize = true;
            AutoSizeMode = AutoSizeMode.GrowAndShrink;
            Padding = new Padding(22);

            var stack = new FlowLayoutPanel
            {
                FlowDirection = FlowDirection.TopDown,
                AutoSize = true,
                AutoSizeMode = AutoSizeMode.GrowAndShrink,
                WrapContents = false,
            };
            var title = new Label
            {
                Text = "J.A.R.V.I.S.",
                AutoSize = true,
                Font = new Font("Segoe UI Semibold", 18f),
                ForeColor = Color.FromArgb(31, 182, 255),
                Margin = new Padding(0, 0, 0, 6),
            };
            var said = new Label { Text = message, AutoSize = true, MaximumSize = new Size(440, 0), Margin = new Padding(0, 0, 0, 14) };
            stack.Controls.Add(title);
            stack.Controls.Add(said);
            stack.Controls.Add(Choose(running ? "Restart J.A.R.V.I.S." : "Start J.A.R.V.I.S.", "restart"));
            stack.Controls.Add(Choose("Open File Explorer", "explorer"));
            stack.Controls.Add(Choose("Open Task Manager", "taskmgr"));
            stack.Controls.Add(Choose("Sign out", "signout"));
            stack.Controls.Add(Choose("Back to the normal desktop (signs out)", "normal"));
            if (running) stack.Controls.Add(Choose("Cancel", null));
            var tip = new Label
            {
                Text = RESCUE_TEXT + " brings this back at any time. Ctrl+Alt+Del always works too.",
                AutoSize = true,
                MaximumSize = new Size(440, 0),
                ForeColor = Color.FromArgb(120, 160, 190),
                Font = new Font("Segoe UI", 9f),
                Margin = new Padding(0, 12, 0, 0),
            };
            stack.Controls.Add(tip);
            Controls.Add(stack);
        }

        Button Choose(string text, string choice)
        {
            var b = new Button
            {
                Text = text,
                Width = 440,
                Height = 38,
                FlatStyle = FlatStyle.Flat,
                BackColor = Color.FromArgb(6, 22, 36),
                ForeColor = Color.FromArgb(201, 238, 255),
                Margin = new Padding(0, 0, 0, 8),
                Cursor = Cursors.Hand,
            };
            b.FlatAppearance.BorderColor = Color.FromArgb(31, 182, 255);
            b.Click += delegate
            {
                if (choice == "normal" && MessageBox.Show(this,
                        "Switch this account back to the normal Windows desktop and sign out now?",
                        "J.A.R.V.I.S.", MessageBoxButtons.YesNo, MessageBoxIcon.Question) != DialogResult.Yes)
                    return;
                if (choice == "signout" && MessageBox.Show(this, "Sign out now?",
                        "J.A.R.V.I.S.", MessageBoxButtons.YesNo, MessageBoxIcon.Question) != DialogResult.Yes)
                    return;
                Choice = choice;
                Close();
            };
            return b;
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
