# 第三方素材与许可

本仓库包含以下第三方素材。除下列条目外，其余代码与文档版权归仓库所有者所有，
未授予开源许可证（默认保留所有权利）。

| 素材 | 位置 | 许可 | 来源 |
| --- | --- | --- | --- |
| dsh-pet 桌宠形象与 LICENSE | `app/web/dsh-pet-LICENSE.txt`、`app/web/idle.webm` | MIT，Copyright © 2026 PC2005-cloud | 随原始许可文件一并保留 |
| 三维教室渲染依赖 | `app/web/classroom/vendor/` | 见该目录内各库自带许可 | three.js 及其生态 |

## 云端模型服务

本项目通过 OpenAI 兼容接口调用第三方模型服务（当前配置 `https://api.deepseek.com`，模型 `deepseek-flash`）。
模型服务的使用条款、计费与数据处理规则由对应服务提供方决定，与本仓库许可无关。
本仓库不包含任何 API Key；Key 只在运行时从环境变量或本机表单读入进程内存。

## 截图中的第三方内容

`docs/images/` 下的截图均为本项目自建界面的真实截屏；`docs/images/paper-sample.jpg` 是自制印刷样张，
不含他人作品。板卡截图中的相机区域已按隐私规则遮蔽。
