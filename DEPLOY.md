# AutoQA Studio 跨服务器部署方案

本文档提供将 **AutoQA Studio（小程序视觉自动化测试平台）** 部署到新 Linux 服务器（含 ESXi 虚拟机 / 物理机 / 迷你主机）的完整方案。

---

## 一、目标服务器环境要求

* **操作系统**：Ubuntu 20.04 / 22.04 / 24.04 或 Debian 11 / 12（`x86_64`）
* **硬件建议**：2 核 CPU / 2 GB 内存 / 2 GB 磁盘以上（`scrcpy` 模式几乎不吃 CPU）
* **网络要求**：
  * 若使用 **Wi-Fi 无线调试**：目标服务器需与 Android 测试机处于**同一局域网**（可互通）。
  * 放行入站端口：**TCP `3080`**（Web 页面 + WebSocket 实时流共用同一端口，可通过 `PORT` 环境变量修改）。
* **基础依赖**：`adb`、`ffmpeg`、`Node 22`、`scrcpy-server-v2.7`、`@midscene/cli` —— **均已集成进 `deploy/setup.sh` 自动安装，无需手动逐个折腾**。

---

## 二、部署步骤（约 3~5 分钟）

### Step 1：将项目代码传到新服务器
**方式 A（推荐：直接打包传输，不带 `node_modules`）**
在当前服务器执行：
```bash
cd /home/opencode/.gemini/antigravity/scratch
tar --exclude='node_modules' --exclude='client/node_modules' --exclude='client/dist' --exclude='.runtime' \
  -czf /tmp/miniapp-auto-qa.tar.gz miniapp-auto-qa
scp /tmp/miniapp-auto-qa.tar.gz <新服务器用户>@<新服务器IP>:/tmp/
```

*(提示：上述打包**会包含** `data/store.json`，迁移后你在当前服务器配好的 **API Key、模型路由、测试套件、设备配置**都会自动带过去；若希望全新空白启动，打包时追加 `--exclude='data/store.json'` 即可。)*

在新服务器上解压到 `/opt/miniapp-auto-qa`（或任意目录）：
```bash
sudo mkdir -p /opt
sudo tar -xzf /tmp/miniapp-auto-qa.tar.gz -C /opt
sudo chown -R $USER:$USER /opt/miniapp-auto-qa
```

*(也可直接 `git clone` 到 `/opt/miniapp-auto-qa`，再单独 `scp data/store.json` 过去。)*

---

### Step 2：运行一键初始化脚本
在新服务器执行：
```bash
cd /opt/miniapp-auto-qa
chmod +x deploy/setup.sh
./deploy/setup.sh
```
脚本会自动完成：
1. `apt` 安装 `adb`、`ffmpeg`；
2. 下载隔离版 **Node v22.14.0** 到 `.runtime/node22`（不污染宿主机环境）；
3. 下载 **`scrcpy-server-v2.7`** 到 `.runtime/`；
4. 通过国内镜像预装官方 **`@midscene/cli` + `@midscene/android`**（自动跳过 Chrome 下载）；
5. 安装前后端依赖并完成前端生产构建（`client/dist`）。

---

### Step 3：配置 `systemd` 守护进程（开机自启 + 崩溃自动拉起）
1. 修改 `deploy/autoqa.service` 中的 `User`（改为新服务器实际用户名）和路径（若未放在 `/opt/miniapp-auto-qa`）：
   ```bash
   sed -i "s/User=opencode/User=$USER/g" /opt/miniapp-auto-qa/deploy/autoqa.service
   ```
2. 注册并启动服务：
   ```bash
   sudo cp /opt/miniapp-auto-qa/deploy/autoqa.service /etc/systemd/system/autoqa.service
   sudo systemctl daemon-reload
   sudo systemctl enable --now autoqa
   sudo systemctl status autoqa
   ```

---

### Step 4：放行防火墙并验证访问
若新服务器开启了 `ufw` 防火墙：
```bash
sudo ufw allow 3080/tcp
```
然后在局域网浏览器访问：
**`http://<新服务器IP>:3080`**

---

## 三、手机迁移注意事项（免踩坑）
* **ADB 指纹信任**：每台新 Linux 服务器的 `~/.android/adbkey` 指纹是新生成的，所以**换到新服务器后，每台安卓机需要重新做一次“首次无线配对”或插一次 USB 点“一律允许”**。
  * *进阶免配对技巧*：如果你不想重新配对手机，可以把当前服务器的 `~/.android/adbkey` 和 `~/.android/adbkey.pub` 直接复制到新服务器的 `~/.android/` 下（权限设为 `600`），新服务器就会继承完全相同的指纹，手机无需重新配对！

---

## 四、日常运维与无损升级命令

```bash
# 查看实时运行日志
sudo journalctl -u autoqa -f

# 重启服务
sudo systemctl restart autoqa

# 后续拉取新代码并无损升级（data/store.json 永远不会被覆盖）
cd /opt/miniapp-auto-qa
git pull
.runtime/node22/bin/npm run build
sudo systemctl restart autoqa
```
