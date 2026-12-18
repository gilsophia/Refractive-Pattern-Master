using System;
using System.Diagnostics;
using System.IO;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Threading;
using System.Windows.Forms;

[assembly: AssemblyTitle("折光纹工具箱 · Photoshop 启动器")]
[assembly: AssemblyProduct("折光纹工具箱")]
[assembly: AssemblyCompany("Gil_Sophia")]
[assembly: AssemblyCopyright("All rights reserved Gil_Sophia")]
[assembly: AssemblyVersion("2026.12.15.1")]

internal static class Launcher {
    const string Product = "折光纹工具箱";
    static readonly string Scripts = Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "scripts");
    static readonly string Entry = Path.Combine(Scripts, Product + ".jsx");

    [STAThread]
    static int Main() {
        Application.EnableVisualStyles();
        bool first;
        using (var guard = new Mutex(true, @"Local\GilSophia.RefractionMaster.Launch", out first)) {
            if (!first) {
                MessageBox.Show("工具箱正在读取图层或已打开，请切回 Photoshop 查看。", Product);
                return 0;
            }
            if (!File.Exists(Entry) || !File.Exists(Path.Combine(Scripts, "ZGPreview.exe"))) {
                MessageBox.Show("工具箱文件不完整，请重新运行安装包。", Product);
                return 1;
            }
            if (Process.GetProcessesByName("Photoshop").Length == 0) {
                MessageBox.Show("请先在 Photoshop 打开要处理的 PSD，再双击桌面的折光纹工具箱。", Product,
                                MessageBoxButtons.OK, MessageBoxIcon.Information);
                return 0;
            }
            try {
                object app;
                try { app = Marshal.GetActiveObject("Photoshop.Application"); }
                catch (COMException) {
                    app = Activator.CreateInstance(Type.GetTypeFromProgID("Photoshop.Application", true));
                }
                try {
                    try { ((dynamic)app).BringToFront(); } catch (Exception) {}
                    Run(app, Entry);
                } finally { Marshal.ReleaseComObject(app); }
                return 0;
            } catch (Exception e) {
                if (MessageBox.Show("未能直接打开工具箱。请先关闭 Photoshop 中的其他对话框，再试一次。\n\n也可以把「折光纹工具箱.jsx」拖入 Photoshop。现在定位脚本吗？\n\n" +
                    e.GetBaseException().Message, Product, MessageBoxButtons.YesNo, MessageBoxIcon.Information) == DialogResult.Yes)
                    Process.Start("explorer.exe", "/select,\"" + Entry + "\"");
                return 1;
            }
        }
    }
    internal static void Run(object app, string entry) {
        ((dynamic)app).DoJavaScriptFile(entry);
    }
}
