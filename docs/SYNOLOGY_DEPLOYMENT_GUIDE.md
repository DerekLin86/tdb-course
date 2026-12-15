# Synology NAS 方案 A 高效自動化部署操作指南

本手冊指導如何透過 **GitHub Actions 自動建置** 與 **Synology DSM Container Manager (Docker)** 高效運行 `triple-d-ballet-class`，徹底避免在 NAS 上編譯消耗運算資源與記憶體。

---

## 流程總覽架構

```mermaid
flowchart LR
    Dev[本機開發開發提交] -->|git push main| GHA[GitHub Actions Runner]
    subgraph GitHub 雲端環境 (免費 runner)
      GHA -->|編譯 Angular & FastAPI| Build[Docker Buildx linux/amd64]
      Build -->|發布 Image| GHCR[(GitHub Container Registry)]
    end
    subgraph Synology NAS 環境 (純拉取運行)
      GHCR -->|docker compose pull| CM[Container Manager]
      CM --> Backend[tdb-backend :8000]
      CM --> Frontend[tdb-frontend :8080]
      Backend <--> Data[(NAS 實體硬碟 /volume1/docker/triple-d-ballet/data)]
    end
    Client[用戶端 (iPad / 手機 / 瀏覽器)] -->|http://NAS_IP:8080| Frontend
```

---

## 第一步：GitHub 儲存庫與 Package 權限設定

1. **推送代碼至 GitHub**：
   ```bash
   git add .github/workflows/deploy.yml docker-compose.yml .env.example
   git commit -m "feat(ci): add GHCR build workflow and NAS compose setup"
   git push origin main
   ```
2. **確認 GitHub Actions 建置完成**：
   - 前往 GitHub 儲存庫的 **Actions** 分頁，確認 `Build and Push Docker Images to GHCR` 執行完畢（綠色勾勾）。
3. **設定 Package 公開權限（最簡化 NAS 拉取）**：
   - 進入 GitHub 個人首頁 -> **Packages** -> 找到 `tdb-frontend` 與 `tdb-backend`。
   - 點選進入 **Package settings** -> 最下方 **Danger Zone** -> **Change package visibility** -> 選擇 **Public**。
   - *(若保持 Private，需在 NAS 端執行 `docker login ghcr.io`，輸入 GitHub 帳號與具備 `read:packages` 權限的 Personal Access Token)*。

---

## 第二步：Synology NAS 目錄與資料夾準備

1. 開啟 Synology DSM **File Station**。
2. 進入 `docker` 共享資料夾（若無則手動建立），建立專案結構：
   ```
   /docker/
   └── triple-d-ballet/
       ├── docker-compose.yml
       ├── .env
       └── data/              <-- 用於存放 SQLite 資料庫
   ```
3. **設定資料夾權限（關鍵）**：
   - 右鍵點擊 `data` 資料夾 -> **內容** -> **權限**。
   - 新增 `Everyone` 或 `docker` 群組具備 **讀取與寫入** 權限，避免 SQLite 容器寫入時產生 `attempt to write a readonly database` 錯誤。

---

## 第三步：部署至 Synology Container Manager

### 方式 1：DSM 圖形介面操作（Container Manager，DSM 7.2+ 推薦）

1. 開啟 DSM 中的 **Container Manager** 套件。
2. 點選左側 **專案 (Project)** -> 點選 **新增 (Create)**。
3. 設定專案內容：
   - **專案名稱**：`triple-d-ballet`
   - **路徑**：選擇 `/docker/triple-d-ballet`
   - **來源**：選擇 **建立 docker-compose.yml**。
4. 將專案中的 [`docker-compose.yml`](file:///Users/derek.lin/GIT_POOL/triple-d-ballet-class/docker-compose.yml) 內容貼入文字編輯區。
5. 在同一畫面勾選「啟用環境變數檔」，並填入或建立 `.env`：
   ```bash
   IMAGE_REPO=<你的GitHub帳號或組織名>/triple-d-ballet-class
   IMAGE_TAG=latest
   FRONTEND_PORT=8080
   DATA_VOLUME_PATH=/volume1/docker/triple-d-ballet/data
   JWT_SECRET=<openssl rand -hex 32 產生的 64 字元>
   ADMIN_USERNAME=<管理員帳號>
   ADMIN_PASSWORD='<至少 8 字元的管理員密碼>'
   ```
6. 點選下一步，勾選「在專案建立完成後建置專案」，點擊完成。
7. Container Manager 將在數十秒內直接自 GHCR 下載最新映像檔並啟動所有容器！訪問網址即為 `http://<NAS_IP>:8080`。

---

### 方式 2：SSH 終端機指令（進階用戶）

透過 SSH 連線進入 Synology NAS：
```bash
cd /volume1/docker/triple-d-ballet

# 1. 建立 .env 檔案並設定好變數
cp .env.example .env
nano .env

# 2. 一鍵拉取最新映像檔並在背景啟動
docker compose pull
docker compose up -d
```

### 補充：JWT 金鑰與管理員帳號設定（必讀）

後端自本版起需要 `JWT_SECRET`，並可透過 `ADMIN_USERNAME` / `ADMIN_PASSWORD` 自動建立管理員帳號。以上變數僅寫於 NAS 的 `.env`，切勿提交至 GitHub。

**1. `JWT_SECRET`（正式環境必填）**

- 產生方式：在終端機執行 `openssl rand -hex 32`，將輸出結果填入 `.env`，格式為 `JWT_SECRET=<輸出結果>`。
- 若未設定、仍為預設值，或長度少於 32 字元，後端容器將拒絕以正式環境啟動：容器會退出並不斷重啟，container log 會出現 `RuntimeError`。
- 未設定時，`docker compose` 會直接報錯而不啟動。
- 之後更換 `JWT_SECRET` 會使所有已登入的使用者登出，需重新登入。
- 更換 `ADMIN_PASSWORD` 或 `ADMIN_USERNAME` **不會**使已簽發的登入權杖失效，權杖仍會有效至到期（預設 72 小時）。若帳號或密碼可能已外洩，請同時更換 `JWT_SECRET` 並重啟後端容器，即可立即登出所有使用者。

**2. `ADMIN_USERNAME` / `ADMIN_PASSWORD`（選填）**

- 後端每次啟動時都會執行：帳號不存在則建立；已存在則確保角色為 `admin`，且僅在密碼變更時重新雜湊。修改密碼後需重啟容器方能生效。
- 資料庫僅儲存 PBKDF2 雜湊值，明文密碼只存在於 NAS 的 `.env`。
- 密碼請以單引號包住，例如 `ADMIN_PASSWORD='你的密碼'`，避免 `$`、`#` 等字元被 Docker Compose 的 `.env` 解析。
- 帳號最多 64 字元、密碼最多 128 字元（與登入請求的長度上限一致）。密碼少於 8 字元、帳號超過 64 字元或密碼超過 128 字元時，會略過建立與更新，僅於 container log 顯示警告；可執行 `docker logs tdb-backend` 查看。
- 修改 `ADMIN_USERNAME` 會建立新帳號，並使舊帳號的密碼失效。
- 移除這兩個變數**不會**停用既有的管理員帳號。
- 修改 `ADMIN_USERNAME` 後，舊帳號仍保留於帳號列表中且角色為 `admin`，但因已無密碼，無法再以密碼登入。若該帳號不應保留管理員權限，請於「帳號管理」變更其角色。
- 後端必須以單一程序執行（本專案提供的 `docker-compose.yml` 已符合：僅一個 `tdb-backend` 容器，uvicorn 未加 `--workers`）。不支援以多個後端程序或容器同時連接同一資料庫；舊程序可能在密碼輪替後寫回先前的密碼。

**3. 既有部署的升級順序（請依序執行）**

1. 確認 `.env` 與 `docker-compose.yml` 位於同一資料夾（例如 `/volume1/docker/triple-d-ballet/.env`）。若先前部署未使用 `.env`（所有變數皆有預設值），請現在建立；至少需包含三個新變數 `JWT_SECRET`、`ADMIN_USERNAME`、`ADMIN_PASSWORD`，其餘變數為選填。
2. 以新版 `docker-compose.yml` 覆蓋 NAS 上的同名檔案（Container Manager 專案可於專案設定中更新 compose 內容）。
3. 先驗證再繼續：於該資料夾執行 `docker compose config`（或 Container Manager 的對應功能），確認 `JWT_SECRET` 已顯示數值，且未出現 `JWT_SECRET is required` 錯誤。注意：此指令會以明文顯示 `JWT_SECRET` 與 `ADMIN_PASSWORD`，輸出內容不可截圖、貼上或分享，執行完畢後請清除終端機畫面（例如執行 `clear`）。
4. 執行一次 `docker compose up -d`，讓後端容器以新變數重新建立。即使新映像檔尚未發佈，此步驟仍必須執行，因為容器會保留建立時的環境變數。
5. 最後才拉取新映像檔並重建容器：`docker compose pull && docker compose up -d`（或交由 Watchtower 自動完成）。

> **警告（Watchtower 使用者）**：Watchtower 會以容器既有的環境變數重建容器。若在完成步驟 1–4 之前就有新映像檔發佈，後端將缺少 `JWT_SECRET` 而不斷重啟。請於完成步驟 1–4 後才推送新版至 GitHub，或在升級期間先停止 `tdb-watchtower` 容器。
>
> **復原**：若後端已處於不斷重啟狀態，請完成步驟 1–3，再執行 `docker compose up -d`。
>
> 註：上述 Watchtower 行為為其官方文件所述之設計，尚未在本 NAS 上實際測試。

**4. 登入與自動更新**

- 登入網址：`http://<NAS_IP>:8080/login`，於「或使用帳號密碼登入」表單（位於 LINE 登入按鈕下方）輸入上述管理員帳號與密碼。
- Watchtower 自動更新為選用功能（需加上 `--profile auto-update`）。未啟用時，NAS 會持續執行舊版映像檔，直到手動執行 `docker compose pull && docker compose up -d` 為止。

---

## 第四步：日常版本更新（兩種模式）

### 模式 A：手動一鍵更新
每當你在本地推新版本至 GitHub `main`，GitHub Actions 完成建置後，你只需在 NAS 執行：
- **Container Manager GUI**：至「專案」-> 對 `triple-d-ballet` 點右鍵 -> 點擊 **重組 (Build / Pull)**。
- **SSH 指令**：
  ```bash
  cd /volume1/docker/triple-d-ballet && docker compose pull && docker compose up -d
  ```

### 模式 B：完全自動化熱更新（Watchtower）
若希望連點擊都不用，啟動時開啟 watchtower profile：
```bash
docker compose --profile auto-update up -d
```
Watchtower 將在背景每 5 分鐘自動檢查 GHCR 是否有新版 image，若發現更新則自動平滑重啟前端與後端容器，實現無人值守自動部署！
