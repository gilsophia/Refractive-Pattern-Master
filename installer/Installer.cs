using System;
using System.IO;
using System.Drawing;
using System.Diagnostics;
using System.Reflection;
using System.Security.Cryptography;
using System.Text;
using System.Windows.Forms;
using System.Runtime.InteropServices;

[assembly: AssemblyTitle("折光纹工具箱 · Photoshop 安装程序")]
[assembly: AssemblyProduct("折光纹工具箱")]
[assembly: AssemblyCompany("Gil_Sophia")]
[assembly: AssemblyCopyright("All rights reserved Gil_Sophia")]
[assembly: AssemblyVersion("2026.12.15.2")]

internal static class Package {
    internal const string Launcher = "启动折光纹工具箱.exe";
    internal const string LinkName = "折光纹工具箱【Ps】";
    internal static readonly string[] Files = {
        Launcher, @"scripts\折光纹工具箱.jsx", @"scripts\ZGPreview.exe",
        @"branding\ZG_logo.ico", "使用说明.txt", "LICENSE.txt"
    };
    internal static Stream Resource(string name) {
        return typeof(Package).Assembly.GetManifestResourceStream(name);
    }
    internal static string Read(string name) {
        using (var reader = new StreamReader(Resource(name), Encoding.UTF8))
            return reader.ReadToEnd().Replace("\r\n","\n").Replace("\n","\r\n");
    }
    static string Hash(string path) {
        using (var sha=SHA256.Create())
        using (var file=File.OpenRead(path))
            return BitConverter.ToString(sha.ComputeHash(file)).Replace("-","");
    }
    static readonly string[] Hashes = Read("Hashes").Split(new[]{'\r','\n'}, StringSplitOptions.RemoveEmptyEntries);
    static bool Matches(string dir) {
        if (Hashes.Length != Files.Length) return false;
        for (int i=0;i<Files.Length;i++) {
            string path=Path.Combine(dir,Files[i]);
            if (!File.Exists(path) || Hash(path)!=Hashes[i]) return false;
        }
        return true;
    }
    // Keep previous releases and user-edited files intact, even on a repair install.
    internal static string Target(string root) {
        for (int n=1;n<100;n++) {
            string dir=Path.Combine(root,"2026.12.15" + (n==1 ? "" : " ("+n+")"));
            if (!File.Exists(dir) && (!Directory.Exists(dir) || Matches(dir))) return dir;
        }
        throw new IOException("请检查安装目录中的旧版本。");
    }
    static void Extract(string dir) {
        if (Directory.Exists(dir)) {
            if (Matches(dir)) return;
            throw new IOException("目录内容已变化。请重新打开安装程序。");
        }
        string stage=dir+".tmp-"+Guid.NewGuid().ToString("N");
        Directory.CreateDirectory(stage);
        try {
            for (int i=0;i<Files.Length;i++) {
                string path=Path.Combine(stage,Files[i]);
                Directory.CreateDirectory(Path.GetDirectoryName(path));
                using (var src=Resource("File"+i))
                using (var dst=new FileStream(path,FileMode.CreateNew,FileAccess.Write)) src.CopyTo(dst);
            }
            if (!Matches(stage)) throw new InvalidDataException("文件校验失败，请重新获取安装包。");
            Directory.Move(stage,dir);
        } finally {
            if (Directory.Exists(stage)) Directory.Delete(stage,true);
        }
    }
    internal static string Install(string dir,string desktop) {
        Extract(dir);
        if (String.IsNullOrEmpty(desktop) || !Directory.Exists(desktop))
            throw new IOException("找不到当前用户的桌面。");
        string exe=Path.Combine(dir,Launcher);
        dynamic shell=Activator.CreateInstance(Type.GetTypeFromProgID("WScript.Shell",true));
        try {
            for (int n=1;n<100;n++) {
                string name=LinkName+(n==1 ? "" : " ("+n+")")+".lnk";
                string path=Path.Combine(desktop,name);
                bool exists=File.Exists(path);
                if (Directory.Exists(path)) continue;
                dynamic link=shell.CreateShortcut(path);
                try {
                    if (exists && (!String.Equals((string)link.TargetPath,exe,StringComparison.OrdinalIgnoreCase)
                                || !String.IsNullOrEmpty((string)link.Arguments))) continue;
                    link.TargetPath=exe;
                    link.WorkingDirectory=dir;
                    link.IconLocation=Path.Combine(dir,@"branding\ZG_logo.ico")+",0";
                    link.Description="先在 Photoshop 打开 PSD，再双击启动折光纹工具箱。";
                    link.Save();
                    if (!File.Exists(path)) throw new IOException("未能创建桌面快捷方式。");
                    return Path.GetFileNameWithoutExtension(path);
                } finally { Marshal.ReleaseComObject(link); }
            }
            throw new IOException("桌面上已有多个同名快捷方式。");
        } finally { Marshal.ReleaseComObject(shell); }
    }
}

internal sealed class Setup : Form {
    static readonly Color Ink=Color.FromArgb(26,36,44), Soft=Color.FromArgb(80,95,106),
                          Teal=Color.FromArgb(0,103,112), Red=Color.FromArgb(151,45,51);
    readonly string target;
    readonly Label status, heading, firstStep;
    readonly Button install, cancel;
    readonly LinkLabel folder;
    bool installed;

    [STAThread]
    static void Main() {
        Application.EnableVisualStyles();
        Application.SetCompatibleTextRenderingDefault(false);
        try {
            string root=Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
                                     @"Gil_Sophia\RefractionMaster");
            Application.Run(new Setup(Package.Target(root)));
        } catch (Exception e) { MessageBox.Show(e.GetBaseException().Message,"折光纹工具箱"); }
    }
    T Add<T>(T c,int x,int y,int w,int h) where T:Control {
        c.SetBounds(x,y,w,h); Controls.Add(c); return c;
    }
    Label Caption(string text,int x,int y,int w,int h,float size,Color color,bool bold=false) {
        return Add(new Label {Text=text, ForeColor=color, BackColor=Color.Transparent,
             Font=new Font("Microsoft YaHei UI",size,bold?FontStyle.Bold:FontStyle.Regular),
             TextAlign=ContentAlignment.MiddleLeft,UseMnemonic=false},x,y,w,h);
    }
    LinkLabel Link(string text,int x,int y,int w,int h) {
        return Add(new LinkLabel {Text=text,LinkColor=Teal,ActiveLinkColor=Ink,
            TextAlign=ContentAlignment.MiddleLeft,LinkBehavior=LinkBehavior.HoverUnderline},x,y,w,h);
    }
    void Document(string title,string resource) {
        using(var form=new Form {Text=title,StartPosition=FormStartPosition.CenterParent,Icon=Icon,
                Font=Font,ClientSize=new Size(640,478),MinimumSize=new Size(460,340)}) {
            var box=new TextBox {Text=Package.Read(resource), Multiline=true, ReadOnly=true, WordWrap=true,
                ScrollBars=ScrollBars.Vertical, Dock=DockStyle.Fill,BackColor=Color.White,ForeColor=Ink};
            var bottom=new Panel { Dock=DockStyle.Bottom,Height=48 };
            var done=new Button {Text="关闭",DialogResult=DialogResult.OK,Width=86,Height=30,Top=9,Left=538,
                                 Anchor=AnchorStyles.Right|AnchorStyles.Top};
            bottom.Controls.Add(done);form.Controls.Add(box);form.Controls.Add(bottom);
            form.CancelButton=done; form.Shown+=delegate { box.Select(0,0);done.Focus(); };
            form.ShowDialog(this);
        }
    }
    internal Setup(string targetDir) {
        target=targetDir;
        ClientSize=new Size(550,454);
        Font=new Font("Microsoft YaHei UI",9.5f);
        Text="安装折光纹工具箱";
        Icon=Icon.ExtractAssociatedIcon(typeof(Setup).Assembly.Location);
        BackColor=Color.White;
        StartPosition=FormStartPosition.CenterScreen;
        FormBorderStyle=FormBorderStyle.FixedDialog; MaximizeBox=false;
        Add(new Panel { BackColor=Teal },0,0,550,4);
        var icon=Add(new PictureBox {SizeMode=PictureBoxSizeMode.Zoom},18,17,74,74);
        using(var stream=Package.Resource("Logo"))
        using(var image=Image.FromStream(stream)) icon.Image=new Bitmap(image);
        Caption("折光纹工具箱",100,19,340,37,17,Ink,true);
        Caption("Photoshop   /   图层实时预览版    2026.12.15 R2",102,56,419,25,9.5f,Soft);
        Add(new Panel {BackColor=Color.FromArgb(223,230,233)},28,99,494,1);
        heading=Caption("安装到当前用户的电脑",28,111,487,30,11,Ink,true);
        firstStep=Caption("安装后，在 Photoshop 打开 PSD，再双击桌面的「折光纹工具箱【Ps】」。",28,145,496,42,9.5f,Soft);
        Add(new TextBox {Text=target,ReadOnly=true,TabStop=false,ForeColor=Soft,BackColor=Color.FromArgb(246,248,249),
            BorderStyle=BorderStyle.FixedSingle},30,193,490,25);
        Caption("许可对象",28,232,82,27,9.5f,Ink,true);
        Caption("麦德龙纸片超市批发",114,232,280,27,9.5f,Ink);
        Link("查看许可全文",430,232,100,27).LinkClicked+=delegate {Document("使用许可协议","File5");};
        Caption("排除对象",28,266,82,27,9.5f,Red,true);
        Caption("有球U95，以及与作者非友人关系的苏丹的游戏·图奈属性人士。",114,267,412,45,9.5f,Red)
            .TextAlign=ContentAlignment.TopLeft;
        status=Caption("点击「安装」即表示同意许可协议。无需管理员权限。",28,320,496,38,9.5f,Soft);
        Add(new Panel {BackColor=Color.FromArgb(223,230,233)},28,371,494,1);
        Link("使用说明",29,394,84,34).LinkClicked+=delegate {Document("使用说明","File4");};
        folder=Link("打开安装目录",122,394,127,34); folder.Visible=false;
        folder.LinkClicked+=delegate { Process.Start("explorer.exe","\""+target+"\""); };
        install=Add(new Button { Text="安装",BackColor=Teal,ForeColor=Color.White,FlatStyle=FlatStyle.Flat,
            Cursor=Cursors.Hand},299,391,126,40); install.FlatAppearance.BorderSize=0;
        cancel=Add(new Button {Text="退出",UseVisualStyleBackColor=true},436,391,86,40);
        cancel.Click+=delegate { Close(); };install.Click+=delegate { Proceed(); };
        AcceptButton=install;CancelButton=cancel;
        Shown+=delegate { install.Focus(); };
    }
    void Proceed() {
        try {
            if (installed) {
                Process.Start(Path.Combine(target,Package.Launcher));Close();return;
            }
            install.Enabled=false;cancel.Enabled=false;UseWaitCursor=true;
            status.Text="正在校验文件并创建快捷方式…";Refresh();
            string link=Package.Install(target,Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory));
            installed=true;folder.Visible=true;
            heading.Text="已安装，桌面快捷方式已就绪";
            firstStep.Text="在 Photoshop 打开 PSD，然后点「启动工具箱」。下次直接双击桌面的「"+link+"」。";
            status.ForeColor=Teal;status.Text="安装完成。可以直接使用，无需重启 Photoshop。";
            install.Text="启动工具箱";cancel.Text="完成";
        } catch (Exception e) {
            status.ForeColor=Red;status.Text="请查看提示后重试。";
            if (File.Exists(Path.Combine(target,Package.Launcher))) folder.Visible=true;
            MessageBox.Show(this,e.GetBaseException().Message,"折光纹工具箱",MessageBoxButtons.OK,MessageBoxIcon.Warning);
        } finally { UseWaitCursor=false;install.Enabled=true;cancel.Enabled=true; }
    }
}
