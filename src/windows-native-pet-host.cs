using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Text;
using System.Threading;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Input;
using System.Windows.Media;
using System.Windows.Media.Imaging;
using System.Windows.Threading;
using Forms = System.Windows.Forms;
using Icon = System.Drawing.Icon;

internal sealed class NativePet : Window
{
    private readonly System.Windows.Controls.Image image = new System.Windows.Controls.Image();
    private readonly DispatcherTimer timer = new DispatcherTimer();
    private readonly Dictionary<int, BitmapSource[]> frames = new Dictionary<int, BitmapSource[]>();
    private readonly Forms.NotifyIcon tray;
    private readonly Forms.ToolStripMenuItem visibility;
    private readonly string[] menuLabels = GetMenuLabels();
    private BitmapSource sheet;
    private string spritePath;
    private int spriteRows;
    private int row;
    private int column;
    private bool workMode;
    private bool hidden;
    private bool exiting;
    private bool positioned;
    private bool ready;
    private static StreamWriter output;

    public NativePet(Icon icon)
    {
        Title = "CodePet Native Pet";
        WindowStyle = WindowStyle.None;
        ResizeMode = ResizeMode.NoResize;
        AllowsTransparency = true;
        Background = Brushes.Transparent;
        ShowInTaskbar = false;
        ShowActivated = false;
        Topmost = true;
        Content = image;

        var menu = new Forms.ContextMenuStrip();
        AddCommand(menu, menuLabels[0], "chat");
        AddCommand(menu, menuLabels[1], "settings");
        AddCommand(menu, menuLabels[2], "usage");
        AddCommand(menu, menuLabels[3], "live");
        visibility = new Forms.ToolStripMenuItem(menuLabels[4]);
        visibility.Click += delegate { hidden = !hidden; UpdateVisibility(); Send(hidden ? "hide-pet" : "show-pet"); };
        menu.Items.Add(visibility);
        menu.Items.Add(menuLabels[6], null, delegate { ExitPet(); });
        tray = new Forms.NotifyIcon { Icon = icon, Text = "CodePet", ContextMenuStrip = menu, Visible = true };
        tray.DoubleClick += delegate { Send("chat"); };

        MouseLeftButtonDown += delegate(object sender, MouseButtonEventArgs e) {
            if (e.ClickCount == 2) { Send("chat"); return; }
            var start = new Point(Left, Top);
            DragMove();
            if (Math.Abs(Left - start.X) < SystemParameters.MinimumHorizontalDragDistance &&
                Math.Abs(Top - start.Y) < SystemParameters.MinimumVerticalDragDistance) Send("chat");
        };
        MouseRightButtonUp += delegate { var p = Forms.Cursor.Position; menu.Show(p); };
        Closing += delegate(object sender, System.ComponentModel.CancelEventArgs e) {
            if (exiting || Application.Current.Dispatcher.HasShutdownStarted) return;
            e.Cancel = true;
            hidden = true;
            UpdateVisibility();
            Send("hide-pet");
        };
        timer.Tick += delegate { PaintNextFrame(); };
    }

    // Closing also fires during Application.Shutdown, before dispatcher shutdown starts.
    private void ExitPet()
    {
        exiting = true;
        Application.Current.Shutdown();
    }

    private static void Send(string command)
    {
        output.WriteLine(command);
    }

    private static void AddCommand(Forms.ContextMenuStrip menu, string label, string command)
    {
        menu.Items.Add(label, null, delegate { Send(command); });
    }

    private static string[] GetMenuLabels()
    {
        var culture = CultureInfo.CurrentUICulture;
        switch (culture.TwoLetterISOLanguageName) {
            case "ko":
                return new[] { "에이전트 채팅방…", "설정…", "남은 한도 보기…", "Live 음성 대화…", "펫 숨기기", "펫 보이기", "종료" };
            case "ja":
                return new[] { "エージェントチャット…", "設定…", "残りの利用枠…", "Live 音声チャット…", "ペットを隠す", "ペットを表示", "終了" };
            case "zh":
                string locale = culture.Name.ToLowerInvariant();
                if (locale.Contains("-hant") || locale.EndsWith("-tw") || locale.EndsWith("-hk") || locale.EndsWith("-mo")) {
                    return new[] { "代理程式聊天…", "設定…", "查看剩餘額度…", "Live 語音聊天…", "隱藏寵物", "顯示寵物", "結束" };
                }
                return new[] { "智能体聊天…", "设置…", "查看剩余额度…", "Live 语音聊天…", "隐藏宠物", "显示宠物", "退出" };
            default:
                return new[] { "Agent chat…", "Settings…", "View remaining quota…", "Live voice chat…", "Hide pet", "Show pet", "Quit" };
        }
    }

    public void DisposeTray()
    {
        timer.Stop();
        tray.ContextMenuStrip.Dispose();
        tray.Dispose();
    }

    private void UpdateVisibility()
    {
        visibility.Enabled = !workMode;
        visibility.Text = menuLabels[hidden ? 5 : 4];
        if (workMode || hidden || sheet == null) {
            timer.Stop();
            Hide();
            return;
        }
        if (!IsVisible) {
            PaintNextFrame();
            Show();
        }
        timer.Start();
    }

    public void ReadCommand(string line)
    {
        var parts = line.Split('\t');
        if (parts.Length == 2 && parts[0] == "state") {
            SetState(parts[1]);
            return;
        }
        if ((parts.Length != 5 && parts.Length != 6) || parts[0] != "settings") return;
        workMode = parts[1] == "1";
        if (parts.Length == 6) hidden = parts[5] == "1";
        Width = int.Parse(parts[2]);
        Height = Math.Round(Width * 208 / 192);
        if (!positioned) {
            var area = SystemParameters.WorkArea;
            Left = area.Left + area.Width * 0.55;
            Top = area.Bottom - Height - 32;
            positioned = true;
        }
        if (spritePath != parts[4] || spriteRows != int.Parse(parts[3])) {
            var bitmap = new BitmapImage();
            bitmap.BeginInit();
            bitmap.CacheOption = BitmapCacheOption.OnLoad;
            bitmap.UriSource = new Uri(parts[4]);
            bitmap.EndInit();
            bitmap.Freeze();
            sheet = bitmap;
            spritePath = parts[4];
            spriteRows = int.Parse(parts[3]);
            frames.Clear();
            column = 0;
            PaintNextFrame();
        }
        UpdateVisibility();
        if (!ready) {
            ready = true;
            Send(IsVisible ? "ready:visible" : "ready:hidden");
        }
    }

    private void SetState(string state)
    {
        int next = state == "running" ? 7 : state == "review" ? 8 : state == "waiting" ? 6 : state == "failed" ? 5 : 0;
        timer.Interval = TimeSpan.FromMilliseconds(next == 5 || next == 7 ? 250 : 333);
        if (row == next) return;
        row = next;
        column = 0;
        if (IsVisible) PaintNextFrame();
    }

    private BitmapSource[] GetFrames(int spriteRow)
    {
        BitmapSource[] cached;
        if (frames.TryGetValue(spriteRow, out cached)) return cached;
        int width = sheet.PixelWidth / 8;
        int height = sheet.PixelHeight / spriteRows;
        int count = spriteRow == 0 || (spriteRows == 11 && spriteRow >= 6) ? 6 : 8;
        var cells = new List<BitmapSource>(count);
        for (int frame = 0; frame < count; frame++) {
            var crop = new CroppedBitmap(sheet, new Int32Rect(frame * width, spriteRow * height, width, height));
            var pixels = new byte[width * height * 4];
            new FormatConvertedBitmap(crop, PixelFormats.Bgra32, null, 0).CopyPixels(pixels, width * 4, 0);
            for (int i = 3; i < pixels.Length; i += 4) {
                if (pixels[i] == 0) continue;
                cells.Add(crop);
                break;
            }
        }
        return frames[spriteRow] = cells.ToArray();
    }

    private void PaintNextFrame()
    {
        var cells = GetFrames(row);
        if (cells.Length == 0) cells = GetFrames(0);
        if (cells.Length > 0) image.Source = cells[column++ % cells.Length];
    }

    [STAThread]
    private static int Main(string[] args)
    {
        if (args.Length != 2) return 1;
        output = new StreamWriter(Console.OpenStandardOutput(), new UTF8Encoding(false)) { AutoFlush = true };
        bool first;
        using (var mutex = new Mutex(true, "Local\\CodePet.Native." + args[1], out first)) {
            if (!first) return 2;
            var app = new Application { ShutdownMode = ShutdownMode.OnExplicitShutdown };
            using (var icon = new Icon(args[0])) {
                var pet = new NativePet(icon);
                pet.SetState("idle");
                app.SessionEnding += delegate { pet.exiting = true; };
                app.Exit += delegate { pet.DisposeTray(); };
                var input = new Thread(delegate() {
                    using (var reader = new StreamReader(Console.OpenStandardInput(), Encoding.UTF8)) {
                        string line;
                        while ((line = reader.ReadLine()) != null) {
                            string command = line;
                            app.Dispatcher.BeginInvoke(new Action(delegate { pet.ReadCommand(command); }));
                        }
                    }
                    app.Dispatcher.BeginInvoke(new Action(pet.ExitPet));
                }) { IsBackground = true };
                input.Start();
                return app.Run();
            }
        }
    }
}
