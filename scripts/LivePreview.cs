// Build with tools/build_live.py. Dedicated Windows renderer for Photoshop ScriptUI.
using System;
using System.IO;
using System.Text;
using System.Threading;
using System.Drawing;
using System.Drawing.Imaging;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Collections.Generic;

sealed class LivePreview {
    // Run only the geometry and renderer embedded at build time. Layer data
    // enters the JS engine as a string argument, never as executable script.
    const string Js="Chakra.dll";
    [DllImport(Js)] static extern int JsCreateRuntime(uint flags,IntPtr callback,out IntPtr rt);
    [DllImport(Js)] static extern int JsCreateContext(IntPtr rt,out IntPtr ctx);
    [DllImport(Js)] static extern int JsSetCurrentContext(IntPtr ctx);
    [DllImport(Js)] static extern int JsGetUndefinedValue(out IntPtr value);
    [DllImport(Js)] static extern int JsAddRef(IntPtr value,out uint count);
    [DllImport(Js,CharSet=CharSet.Unicode,ExactSpelling=true)] static extern int JsRunScript(string code,UIntPtr cookie,string name,out IntPtr result);
    [DllImport(Js,CharSet=CharSet.Unicode,ExactSpelling=true)] static extern int JsPointerToString(string raw,UIntPtr length,out IntPtr value);
    [DllImport(Js)] static extern int JsCallFunction(IntPtr fn,IntPtr[] args,ushort count,out IntPtr result);
    [DllImport(Js)] static extern int JsStringToPointer(IntPtr value,out IntPtr ptr,out UIntPtr length);
    static IntPtr rt,ctx,fn,undef;
    static void Check(int code){if(code!=0)throw new Exception("JS"+code);}
    static void Init(){
        Check(JsCreateRuntime(0,IntPtr.Zero,out rt));Check(JsCreateContext(rt,out ctx));Check(JsSetCurrentContext(ctx));
        Check(JsGetUndefinedValue(out undef));
        string code="function charIDToTypeID(x){return x;} function stringIDToTypeID(x){return x;}\n";
        foreach(string file in new[]{"core","renderer"})
            using(var sr=new StreamReader(Assembly.GetExecutingAssembly().GetManifestResourceStream(file)))
                code+=sr.ReadToEnd()+"\n";
        Check(JsRunScript(code,UIntPtr.Zero,"live.js",out fn));uint count;Check(JsAddRef(fn,out count));
    }
    static string Run(string raw){
        IntPtr arg,value,ptr;UIntPtr size;
        Check(JsPointerToString(raw,(UIntPtr)raw.Length,out arg));
        Check(JsCallFunction(fn,new[]{undef,arg},2,out value));
        Check(JsStringToPointer(value,out ptr,out size));
        return Marshal.PtrToStringUni(ptr,(int)size.ToUInt32());
    }
    const int S=188,W=S*3;
    struct Pixel {
        internal double u,v,h,dx,dy;
        internal int r,g,b,mask;
    }
    sealed class Sample {
        internal Pixel[] data=new Pixel[S*S];
        internal string meta;
        internal Sample(string raw){
            int start=raw.IndexOf('\n')+1,baseRgb=start+W*W;
            if(start==0||raw.Length!=baseRgb+S*S*4)throw new Exception(raw.StartsWith("ERR EMPTY")?"EMPTY":"PARAM");
            meta=raw.Substring(0,start);
            // Sum the structure tensor over subpixels, so opposing groove
            // edges reinforce each other. Smooth it separately from the relief.
            for(int i=0;i<S*S;i++){
                int x=(i%S)*3,y=(i/S)*3,c=baseRgb+i*4;
                Pixel p=new Pixel();
                p.r=raw[c];p.g=raw[c+1];p.b=raw[c+2];p.mask=raw[c+3];
                for(int j=y;j<y+3;j++)for(int k=x;k<x+3;k++){
                    int q=start+j*W+k;
                    int a=k<1||k>=W-1?0:raw[q+1]-raw[q-1];
                    int b=j<1||j>=W-1?0:raw[q+W]-raw[q-W];
                    p.h+=raw[q];p.dx+=a;p.dy+=b;p.u+=a*a-b*b;p.v+=2*a*b;
                }
                p.h/=9;p.dx/=5;p.dy/=5;data[i]=p;
            }
            Pixel[] copy=(Pixel[])data.Clone();
            for(int i=0;i<S*S;i++){
                int x=i%S,y=i/S;double u=0,v=0;
                for(int j=Math.Max(0,y-2);j<=Math.Min(S-1,y+2);j++)for(int k=Math.Max(0,x-2);k<=Math.Min(S-1,x+2);k++){
                    int q=j*S+k;
                    u+=copy[q].u;v+=copy[q].v;
                }
                double norm=Math.Sqrt(u*u+v*v)+5;
                data[i].u=u/norm;data[i].v=v/norm;
            }
        }
        static double Lobe(double x){return 1/(1+x*x);}
        static double Gloss(double u,double v,double x,double y){
            double d=x*x+y*y,m=.5+.5*((x*x-y*y)*u+2*x*y*v)/(d+.0005);
            return (m*m*m*m+.12*m)/(1+2*d);
        }
        static byte Clamp(double a){return (byte)(a>255?255:a<0?0:a);}
        static double Mix(double a,double b,double c,double d,double fx,double fy){
            return (1-fy)*(a+fx*(b-a))+fy*(c+fx*(d-c));
        }
        internal byte[] Frame(int angle, int style) {
            byte[] buf=new byte[S*S*3];
            double t=angle*Math.PI/180,cos=Math.Cos(t),sin=Math.Sin(t);
            for(int col=0;col<S;col++){
                double screen=(col+.5-S/2)/85,x=screen/(cos-.116*sin*screen),depth=1+.116*sin*x;
                for(int row=0;row<S;row++){
                    double y=(row+.5-S/2)/85*depth;
                    int p=(row*S+col)*3;
                    int bg=((col/9+row/9)%2)*6+37;
                    buf[p]=(byte)(bg+3);buf[p+1]=buf[p+2]=(byte)bg;
                    if(Math.Abs(x)>1||Math.Abs(y)>1)continue;
                    double xx=(x+1)*.5*(S-1),yy=(y+1)*.5*(S-1);
                    int i=(int)Math.Round(yy)*S+(int)Math.Round(xx);
                    Pixel a=data[i];if(a.mask==0)continue;
                    if(style==0){
                        buf[p]=buf[p+1]=buf[p+2]=Clamp(255*(1-a.h));continue;
                    }
                    if(style==2){buf[p]=(byte)a.b;buf[p+1]=(byte)a.g;buf[p+2]=(byte)a.r;continue;}
                    int m=Math.Min(S-2,(int)yy)*S+Math.Min(S-2,(int)xx);
                    double fx=xx-(int)xx,fy=yy-(int)yy;
                    Pixel a0=data[m],a1=data[m+1],a2=data[m+S],a3=data[m+S+1];
                    double nx=Mix(a0.dx,a1.dx,a2.dx,a3.dx,fx,fy),ny=Mix(a0.dy,a1.dy,a2.dy,a3.dy,fx,fy);
                    double h=Mix(a0.h,a1.h,a2.h,a3.h,fx,fy);
                    double X=t+.26*x*cos+.08*y,Y=.22*y-.075*x;
                    double key=Gloss(a.u,a.v,X-.12,Y+.29),fill=Gloss(a.u,a.v,X+.52,Y-.22);
                    double stripe=X-.12+.24*Y-.19*nx+.08*ny;
                    double box=33*Lobe(6*stripe)+23*Lobe(17*(stripe+.06))+25*Lobe(10*(stripe+.76));
                    double light=15+11*Lobe(3*(X+.06))+5*y+box+75*key+50*fill;
                    double tone=light*(.70+.42*h)+nx*(8-17*X)-ny*11;
                    // Preserve the current artwork beneath the moving stamped relief.
                    double mix=.46-.26*h, spec=Math.Max(0,tone-73);
                    buf[p+2]=Clamp((1-mix)*(54+2.72*tone)+mix*a.r);
                    buf[p+1]=Clamp((1-mix)*(23+2.15*tone)+mix*a.g);
                    buf[p]=Clamp((1-mix)*(10+1.04*tone+2.6*spec)+mix*a.b);
                }
            }
            using(var bitmap=new Bitmap(S,S,PixelFormat.Format24bppRgb)){
                var bits=bitmap.LockBits(new Rectangle(0,0,S,S),ImageLockMode.WriteOnly,PixelFormat.Format24bppRgb);
                Marshal.Copy(buf,0,bits.Scan0,buf.Length);bitmap.UnlockBits(bits);
                using(var ms=new MemoryStream()){
                    var header=Encoding.ASCII.GetBytes(meta);ms.Write(header,0,header.Length);
                    bitmap.Save(ms,ImageFormat.Png);return ms.ToArray();
                }
            }
        }
    }
    sealed class Session {
        string image,settings;
        Sample surface;
        internal byte[] Respond(string request) {
            string[] lines=request.Split('\n');
            if(lines.Length!=4)throw new Exception("REQUEST");
            int deg=int.Parse(lines[0]),style=int.Parse(lines[1]);
            if(lines[3].Length>0){image=lines[3];surface=null;}
            if(image==null)throw new Exception("MISS");
            if(surface==null||settings!=lines[2]){
                surface=new Sample(Run("{\"img\":"+image+","+lines[2]+"}"));
                settings=lines[2];
            }
            return surface.Frame(style==1?deg:0,style);
        }
    }
    // Single local user session folder. Process only typed preview requests.
    // One short-lived instance can serve more than one Photoshop dialog.
    static void Main(string[] args) {
        if(args.Length==3 && args[0]=="--check"){
            Init();var session=new Session();
            File.WriteAllBytes(args[2],session.Respond(File.ReadAllText(args[1])));return;
        }
        string root=Path.Combine(Path.GetTempPath(),"ZGPreview_1215b");
        if(!Directory.Exists(root))return;
        bool primary;
        using(var mutex=new Mutex(true,@"Local\ZGPreview_1215b",out primary)){
            if(!primary)return;
            var cache=new Dictionary<string,Session>();
            var allowed=new System.Text.RegularExpressions.Regex(@"^s[0-9]{12,28}_[0-9]{1,9}$");
            DateTime last=DateTime.UtcNow;
            string error=null;
            try { Init(); } catch(Exception e){error=e.Message;}
            while((DateTime.UtcNow-last).TotalSeconds<90 && Directory.Exists(root)){
                foreach(var path in Directory.GetFiles(root,"*.req")){
                    string name=Path.GetFileNameWithoutExtension(path);
                    if(!allowed.IsMatch(name))continue;
                    string id=name.Split('_')[0],dest=Path.Combine(root,name);
                    try{
                        string req=File.ReadAllText(path); File.Delete(path);last=DateTime.UtcNow;
                        if(req=="END"){cache.Remove(id);if(cache.Count==0)return;continue;}
                        byte[] result;
                        try{
                            if(error!=null)throw new Exception(error);
                            if(!cache.ContainsKey(id)){if(cache.Count>8)cache.Clear();cache[id]=new Session();}
                            result=cache[id].Respond(req);
                        }catch(Exception e){result=Encoding.ASCII.GetBytes("ERR "+e.Message+"\n");}
                        File.WriteAllBytes(dest+".part",result);File.Move(dest+".part",dest+".out");
                    } catch(IOException){} catch(UnauthorizedAccessException){}
                }
                Thread.Sleep((DateTime.UtcNow-last).TotalMilliseconds<650?4:30);
            }
        }
    }
}

