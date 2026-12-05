# hypit-provider-zhenzhen-muse

可复用的 Hypit Runtime Endpoint Provider，把 Zhenzhen/Muse 的视频与图像生成能力包装成标准 Hypit 生成能力。上游接口文档：[ZhenZhenAI API](https://api.seedance.nz/docs/)。

覆盖两个 Muse 模型：

| 能力 | 远端模型 | 提交 / 轮询 |
| --- | --- | --- |
| 视频 | `zhenzhen-video-muse` | `POST /v1/video/generations`、`GET /v1/video/generations/{id}` |
| 图像 | `zhenzhen-image-muse` | `POST /v1/image/generations`、`GET /v1/image/generations/{id}` |

Provider 负责：按文件内容校验并上传参考图 → 提交任务 → 保存任务 receipt → 轮询 → 下载结果并写入 Hypit resources。参考图上传走 `/v1/files/upload`，只有公网 HTTPS 地址会被接受。

## 前提：Hypit CLI ≠ Hypit Skill

用户级 Hypit **Skill** 只提供制作规范与文档，不包含可执行命令。先确认 CLI 可用：

```bash
hypit --version
hypit paths
```

若提示 `command not found`，安装可执行包（二选一）：

```bash
npm install --global @hypit/hypit       # 全局命令
npm install --save-dev @hypit/hypit     # 项目内，用 npm exec --no -- hypit ... 调用
```

## 安装到你的 Hypit 工程

在**工程根目录**安装（不是装进 WorkBuddy）：

```bash
npm install /Users/apron/Documents/github/hypit-provider-zhenzhen-muse
npm install @hypit/runtime-local
```

`@hypit/hypit`、`@hypit/generation`、`@hypit/runtime-local` 是 peerDependencies，由宿主 Hypit 环境提供，npm 7+ 会自动补齐缺失的 peer。要求 Node `>=22.15.0`；开发验证版本：`@hypit/hypit 0.3.7` / `@hypit/generation 0.1.0` / `@hypit/runtime-local 0.1.1`。

> 包必须真实出现在工程的 `node_modules` 中：Hypit 需要加载所有已声明的 Endpoint 包来发现能力，任何一个声明包未安装都会阻塞发现。

## 配置 Runtime Profile

把包内 `config/hypit.runtime.json` 复制为工程根目录的 `hypit.runtime.json`，或把其中的 `zhenzhen.muse` Endpoint 合并进现有 Profile：

```json
{
  "endpoints": {
    "zhenzhen.muse": {
      "use": "hypit-provider-zhenzhen-muse",
      "config": {
        "baseUrl": "https://api.seedance.nz",
        "apiKey": { "store": "local", "key": "seedance.apiKey" },
        "concurrency": 2,
        "pollIntervalMs": 5000
      }
    }
  }
}
```

`baseUrl` 必须 HTTPS（本地网关开发可用 loopback HTTP）；`concurrency` / `pollIntervalMs` 必须是正整数。API Key 不要写进 JSON。

若使用独立 Profile：`hypit runtime use hypit.runtime.json`；新工程先 `hypit runtime init` 再合并 Endpoint。

**能力路由**：该 Endpoint 同时实现 `@hypit/seedance@1#seedance-2-mini`（视频）与 `@hypit/gpt-image@1#gpt-image-2`（图像）。若 Profile 中只有这一个合格 Endpoint，生成请求会自动路由过来；若声明了第二个实现同一能力的 Endpoint，需要在 Profile 里补能力到 Endpoint 的映射。

## 完整使用流程

```bash
cd /path/to/your-hypit-project

# 1. 安装模块
npm install /Users/apron/Documents/github/hypit-provider-zhenzhen-muse

# 2. 选中 Profile
cp /Users/apron/Documents/github/hypit-provider-zhenzhen-muse/config/hypit.runtime.json ./hypit.runtime.json
hypit runtime use hypit.runtime.json

# 3. 配置 API Key（不要写进 JSON）
printf 'sk-你的密钥' > /tmp/seedance.key
hypit auth login zhenzhen.muse --from /tmp/seedance.key
rm /tmp/seedance.key

# 4. 验证
hypit doctor --endpoint zhenzhen.muse
hypit auth status zhenzhen.muse
hypit plan runs/build.svrun

# 5. 照常构建
hypit build runs/build.svrun --follow
hypit get <build-id> --output final.video --to output/final.mp4
```

## 在 SVML 中使用

沿用 Hypit 的 author surface；SVML 中的模型名是固定能力槽位，真正的远端 Muse 模型由 Endpoint 固定，无需在 SVML 里指定 Endpoint。

视频：

```xml
<seedance:ReferenceVideo
  id="clip"
  model="mini"
  prompt="Gently animate the reference scene with natural sound"
  duration="5"
  aspect-ratio="16:9"
>
  <seedance:Reference image={referenceFrame} person-reference="true"/>
</seedance:ReferenceVideo>
```

图像：

```xml
<gpt-image:TextToImage
  id="still"
  prompt="A blue ceramic mug on an ivory table"
  aspect-ratio="1:1"
/>
```

## 参数与限制

| 输入 | 支持情况 |
| --- | --- |
| `prompt` | 视频、图像都必填，空白字符串会被拒绝 |
| `duration` | 仅视频：2–10 秒整数，默认 10 秒 |
| `resolution` | 仅视频：只支持 `720p` |
| `aspectRatio` | `auto`、`1:1`、`16:9`、`9:16`、`4:3`、`3:4`、`3:2`、`2:3`；`adaptive` 视为 `auto` |
| `referenceImage` / `images` | 最多 9 张有序参考图；上传后按序写入 `images` |
| `generateAudio` | 视频总是带音频且无关闭开关；显式 `true` 会在提交前拒绝 |
| `referenceVideo` / `referenceAudio` / `firstFrame` / `lastFrame` / `webSearch` | Muse 不支持，会在规划或提交前拒绝 |
| `background` / 分辨率档位 / 像素尺寸 | 图像不支持，会被拒绝 |
| `personReference` | Seedance surface 的分类字段，不会传给 Muse，图片仍按普通参考图提交 |

参考图按文件内容签名识别，仅接受 PNG / JPEG / WebP；单次请求原始字节合计 ≤11 MiB。Muse 的参考图只引导构图，不保证逐帧复现。URL 过期前请保存生成结果。

费用在任务完成后结算，失败任务退款，价格以服务商控制台为准。提交超时或遇到 5xx 时任务可能已被受理：Provider 会明确报告“结果未知”而不自动重发，请先到 Zhenzhen 控制台核对，再决定是否重试；轮询超时后应保存 task ID 继续查询，不要重复提交。

## 编程式复用

不依赖 Hypit 的纯请求翻译：

```js
import { toVideoPayload, toImagePayload, parseTask } from "hypit-provider-zhenzhen-muse/translate";

const payload = toVideoPayload({
  prompt: "Ocean waves at sunset, natural wave sounds",
  duration: 5,
  ratio: "16:9",
});
```

完整 Provider 工厂从包入口导出，但必须由 Hypit Runtime/loader 加载，不能直接在普通 Node 进程中导入：

```js
// 仅示意；实际由 Hypit 加载 Provider 包
import { createZhenzhenMuseProvider } from "hypit-provider-zhenzhen-muse";
```

## 开发与打包

```bash
npm install
npm test
npm pack
```

`npm pack` 会先编译，包内包含编译产物、类型声明、Runtime 配置模板和本说明。
