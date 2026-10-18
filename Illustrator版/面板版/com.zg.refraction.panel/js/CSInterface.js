// CSInterface（按 Adobe 官方 CSInterface.js 的调用约定实现）
// 关键: __adobe_cep__.evalScript(script, callback) 的第二个参数必须是回调"函数"本身,
// CEP 执行完 JSX 后会以结果字符串调用它。（此前用回调名字符串的写法不会触发回调。）
function CSInterface() {}

CSInterface.prototype.evalScript = function (script, callback) {
    if (callback === undefined || callback === null) {
        callback = function (result) {};
    }
    if (!window.__adobe_cep__) {
        callback('ERR: 未检测到 CEP 环境（window.__adobe_cep__ 不存在）');
        return;
    }
    try {
        window.__adobe_cep__.evalScript(script, callback);
    } catch (e) {
        callback('ERR:' + (e && e.message ? e.message : String(e)));
    }
};

CSInterface.prototype.getHostEnvironment = function () {
    try { return JSON.parse(window.__adobe_cep__.getHostEnvironment()); } catch (e) { return null; }
};

CSInterface.prototype.getExtensionId = function () {
    try { return window.__adobe_cep__.getExtensionId(); } catch (e) { return ''; }
};

CSInterface.prototype.getOSInformation = function () {
    if (navigator.platform.indexOf('Win') >= 0) return 'Windows';
    if (navigator.platform.indexOf('Mac') >= 0) return 'Mac OS X';
    return navigator.userAgent;
};

CSInterface.prototype.getSystemPath = function (pathType) {
    var path = '';
    try { path = window.__adobe_cep__.getSystemPath(pathType); } catch (e) { return ''; }
    try { path = decodeURI(path); } catch (e2) {}
    if (String(path).indexOf('file:///') === 0) path = path.replace('file:///', '');
    else if (String(path).indexOf('file://') === 0) path = path.replace('file://', '');
    return path;
};
