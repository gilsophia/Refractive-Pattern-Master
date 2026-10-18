# 折光纹工具箱 · Illustrator 版

把 Photoshop 版折光纹工具（Refractive-Pattern-Master / beta0.3）的核心能力移植到 Adobe Illustrator：
按图层生成黑色矢量折光纹，输出独立矢量母版 **.ai**（区域剪裁蒙版 + 黑色填充路径），支持逐组导出 .ai/.svg/.png。

- `scripts/折光纹工具箱.jsx`        GUI 入口（手动分配模式，界面与 PS 版一致）
- `scripts/refraction_core_ai.jsx`  核心库（两个入口共用，必须与入口同目录）
- `scripts/generate_refraction_ai.jsx` job.json 批处理入口
- `scripts/export_groups_ai.jsx`    逐组导出
- `scripts/selftest_core_ai.jsx`    环境/核心自检
- `texture-preview/`                28 种纹样预览图（GUI 使用）
- `安装到Illustrator.ps1`           一键安装脚本版到 Illustrator 脚本菜单（管理员）
- `面板版/`                          CEP 面板版（窗口 → 扩展功能（旧版）），安装见其中说明
- `使用说明.txt`                     使用说明与与 PS 版的差异对照

运行环境：Adobe Illustrator 2020+（实测 Illustrator 2026 / 30.6，Windows）。

用法速览：打开源 .ai → 文件 → 脚本 → 浏览 → `scripts/折光纹工具箱.jsx` → 逐层确认 → 生成。
详细说明见 `使用说明.txt`。
