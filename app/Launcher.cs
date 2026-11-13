// JARVIS.exe — the thing you double-click.
//
// It has no window of its own beyond a small "starting" card. It runs
// scripts\app.mjs with Node, hidden, and that script does the real work:
// starts the brain and the face, opens the interface, and stops everything
// when the interface is closed. This program shows the card until JARVIS
// answers, then gets out of the way.
//
// Built by app\build.ps1 with the C# compiler that ships with Windows.

using System;
using System.ComponentModel;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.IO;
using System.Net.Sockets;
using System.Windows.Forms;

static class Launcher
{
    // "localhost" is IPv6 for some servers and IPv4 for others — the face
    // listens on ::1, the bridge on 127.0.0.1 — so either one counts.
    static bool Open(int port) { return Open("127.0.0.1", port) || Open("::1", port); }

    static bool Open(string host, int port)
    {
        try
        {
            using (var c = new TcpClient(host.Contains(":") ? AddressFamily.InterNetworkV6 : AddressFamily.InterNetwork))
            {
                var r = c.BeginConnect(host, port, null, null);
                bool ok = r.AsyncWaitHandle.WaitOne(250) && c.Connected;
                if (ok) c.EndConnect(r);
                return ok;
            }
        }
        catch { return false; }
    }

    static bool Ready() { return Open(8787) && Open(5173); }

    [STAThread]
    static void Main()
    {
        Application.EnableVisualStyles();
        string home = Path.GetDirectoryName(Application.ExecutablePath);
        string script = Path.Combine(home, "scripts", "app.mjs");
        if (!File.Exists(script))
        {
            MessageBox.Show("JARVIS.exe has to stay in the jarvis folder, next to the \"scripts\" folder.",
                "J.A.R.V.I.S.", MessageBoxButtons.OK, MessageBoxIcon.Warning);
            return;
        }

        bool already = Ready();
        try
        {
            var info = new ProcessStartInfo("node", "\"" + script + "\"");
            info.WorkingDirectory = home;
            info.UseShellExecute = false;
            info.CreateNoWindow = true;
            Process.Start(info);
        }
        catch (Win32Exception)
        {
            MessageBox.Show("Node.js was not found on this computer.\nInstall it from https://nodejs.org and try again.",
                "J.A.R.V.I.S.", MessageBoxButtons.OK, MessageBoxIcon.Warning);
            return;
        }

        // Already running: the script only opens another window. Nothing to wait for.
        if (already) return;

        using (var card = new Splash())
        {
            Application.Run(card);
            if (card.TimedOut)
            {
                MessageBox.Show("JARVIS did not start within a minute.\n\nWhat went wrong is written in:\n" +
                    Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "JARVIS", "jarvis.log"),
                    "J.A.R.V.I.S.", MessageBoxButtons.OK, MessageBoxIcon.Warning);
            }
        }
    }

    sealed class Splash : Form
    {
        readonly Timer tick = new Timer();
        readonly DateTime began = DateTime.Now;
        int frame;
        public bool TimedOut;

        public Splash()
        {
            FormBorderStyle = FormBorderStyle.None;
            StartPosition = FormStartPosition.CenterScreen;
            ClientSize = new Size(460, 220);
            BackColor = Color.FromArgb(1, 6, 12);
            ShowInTaskbar = true;
            Text = "J.A.R.V.I.S.";
            TopMost = true;
            DoubleBuffered = true;
            Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath);

            tick.Interval = 120;
            tick.Tick += delegate
            {
                frame++;
                Invalidate();
                // Port checks are cheap but not free; a few times a second is plenty.
                if (frame % 3 == 0 && Ready()) { tick.Stop(); Close(); }
                else if ((DateTime.Now - began).TotalSeconds > 60) { TimedOut = true; tick.Stop(); Close(); }
            };
            tick.Start();
        }

        protected override void OnPaint(PaintEventArgs e)
        {
            var g = e.Graphics;
            g.SmoothingMode = SmoothingMode.AntiAlias;
            g.TextRenderingHint = System.Drawing.Text.TextRenderingHint.ClearTypeGridFit;
            var blue = Color.FromArgb(31, 182, 255);
            using (var edge = new Pen(Color.FromArgb(120, blue), 1f))
                g.DrawRectangle(edge, 0, 0, ClientSize.Width - 1, ClientSize.Height - 1);

            // The reactor: a ring, and an arc going round it while he wakes.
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
