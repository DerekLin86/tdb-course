# Architecture Guide: Triple Dream Ballet (TDB)

本文件定義 `triple-d-ballet-class` 專案之架構原則、目錄模組劃分、邊界規則、核心業務邏輯與驗證閘門。
任何後續開發代理人（Agent）執行任務前，均須優先以此文件為單一架構依據。

---

## 1. System Overview

- **專案定位**：Triple Dream Ballet (TDB) 熟齡成人芭蕾課堂管理系統。核心提供教室現場 iPad 數位手寫簽名簽到台（模式 A）、老師端課程管理與場租防虧損開班門檻監控、以及學生名冊與票卡效期歷程管理。
- **架構模式**：Nx Monorepo (`apps/` 應用外殼與 `libs/` 模組化領域庫)。
- **技術棧 (Tech Stack)**：
  - **Monorepo 工具**：Nx 20.4+
  - **前端框架**：Angular 20+ (Standalone Components, Angular Signals)
  - **後端框架**：Python FastAPI (RESTful API, Pydantic v2, SQLite WAL 持久化，Dev/Prod 資料庫隔離與生產環境重置防護)
  - **語言**：TypeScript 5.6+ / Python 3.13+
  - **樣式**：SCSS（全域變數與 Design Tokens）
  - **繪圖**：HTML5 Canvas 原生手寫貝茲平滑畫布 (Signature Pad)
  - **測試**：Jasmine + Karma + ChromeHeadless (前端) / Pytest (後端)
- **視覺規範 (Visual Aesthetics)**：
  - **風格定位**：TDB 簡約高級感（Quiet Luxury / Modern Elegance）。
  - **背景**：靈動冰霧藍灰環境漸層 `radial-gradient(circle at 50% 18%, #f0f4f9 0%, #e3eaf2 55%, #d8e2ed 100%)`。
  - **主色調 (Primary)**：煙燻乾燥玫瑰色（Dusty Mauve `--primary: #8e5b69`，Hover `--primary-hover: #784855`）。
  - **文字色**：深冷石墨藍 `--text-title: #263342`、沉穩霧灰 `--text-body: #546474`。
  - **核心卡片**：大圓角白色純淨懸浮卡片 (`border-radius: 28px~32px`, 柔和無邊界擴散陰影)。
  - **主題元素（芭蕾 × 針織，電影感質感）**：標題字體 `--font-display`（自架 Cormorant Garamond 600/700/500 italic，僅 Latin，中文回落系統字；品牌字 navbar `.brand-logo`、簽到頁 `.hero-title` 與 `.tdb-eyebrow` 用 700，其餘標題 600，英文副名 `.teacher-en-name` 與簽到頁標語 `.hero-tagline`（桌面）用 500 italic；`--font-display` 只可使用已於 `project.json` `styles` 載入的字重）；`html, body` 背景依序疊加 `--bg-grain`（底片顆粒）、`--bg-knit`（針織 V 形針目）、`--bg-vignette`（暗角）與 `--bg-gradient`；全域 class `.tdb-eyebrow`（節目單式眉標，手機斷點隱藏兩側細線）、`.tdb-divider`（漸隱針目分隔線，`.tdb-divider--center` 置中）、`.tdb-reveal`（緩慢淡入，`.tdb-reveal--late` 延遲；僅在 `prefers-reduced-motion: no-preference` 下作用，簽到頁不使用），皆定義於 `apps/triple-d-ballet-class/src/styles.scss`。
  - **卡片針織底紋與弧線**：`--bg-knit-card`（較淡的針目 tile）只疊在對外頁面的白卡上，由各元件 SCSS 在卡片規則的 `background` 之後寫 `background-image: var(--bg-knit-card); background-size: var(--bg-knit-size);`（`--bg-knit-size` 為針目 tile 尺寸，`html, body` 的 `--bg-knit` 共用；套用於登入 `.login-card`、會員專區 `.account-overview-card`、師資頁 `.hero-profile-card`／`.section-card`、時段調查 `.public-poll-state-card`／`.public-poll-header`／`.slot-selection-panel`、簽到頁 `.hero-card`，手機斷點 `.hero-card` 為 `display: contents` 不繪製背景，改疊在 `.hero-brand-head`）；輸入框、表格與簽名板不疊底紋。全域 class `.tdb-arc` 以 `::before` 在頁首後方畫一道 `--bg-arc` 細弧線（宿主取得 `position: relative; isolation: isolate`，弧線 `z-index: -1`、`pointer-events: none`，高度上限 10rem、手機 6rem）；宿主不得另設 `::before`、`position` 或 `display: contents`。
  - **規範禁止**：嚴格禁止隨意插入刺眼表情符號 (Emoji)、亮粉紅色虛線邊框或高飽和度警示色。

---

## 2. Directory Layout & Module Map

```
triple-d-ballet-class/
├── apps/
│   ├── api/                         # 後端應用 (Python FastAPI + SQLite)
│   │   ├── main.py                  # FastAPI 主程式、CORS、Routers 掛載
│   │   ├── database.py              # Dev/Prod WAL 資料庫連線、環境解析與生產防護 (seed/reset guardrails)
│   │   ├── models/                  # SQLAlchemy / SQLite 資料模型 (user, enrollment, session, attendance)
│   │   ├── schemas/                 # Pydantic v2 CamelCase 序列化合約
│   │   ├── routers/                 # RESTful 端點 (students, sessions, attendance, auth, users, teacher_profiles, system)
│   │   ├── services/                # 業務邏輯 (24h 請假、堂數扣抵、場租損益、簽名存根、LINE 認證)
│   │   ├── tests/                   # Pytest 自動化整合與對抗性測試
│   │   └── project.json             # Nx 專案目標 (api:test)
│   └── triple-d-ballet-class/       # 前端應用外殼 (Shell Application)
│       ├── src/
│       │   ├── app/
│       │   │   ├── app.component.ts/.html/.scss
│       │   │   ├── app.routes.ts    # 路由定義 (Lazy load @libs/ballet/feature)
│       │   │   ├── app.config.ts    # provideHttpClient(withFetch())
│       │   │   └── guards/          # 路由守衛 (authGuard, adminGuard, teacherGuard, linkedStudentGuard)
│       │   ├── styles.scss          # 全域 Design Tokens 與主題變數
│       │   └── main.ts
│       └── project.json
├── libs/
│   ├── ballet/
│   │   ├── data-access/             # [type:data-access, scope:ballet]
│   │   │   ├── src/
│   │   │   │   ├── lib/
│   │   │   │   │   ├── types/       # 全域資料合約 (Student, Attendance, Signature, User, Api)
│   │   │   │   │   ├── services/    # BalletStateService, BalletApiService, AuthService
│   │   │   │   │   └── utils/       # 純函式工具（課堂計費、時段換算等）
│   │   │   │   └── index.ts         # 唯一對外導出進入點 (@libs/ballet/data-access)
│   │   │   └── project.json
│   │   └── feature/                 # [type:feature, scope:ballet]
│   │       ├── src/
│   │       │   ├── lib/
│   │       │   │   ├── kiosk/       # iPad 簽到台元件 (模式 A 手寫簽名)
│   │       │   │   ├── auth/        # LINE 登入授權回呼 (AuthCallback)
│   │       │   │   ├── student/     # 學員專屬頁面 (StudentPortal)
│   │       │   │   └── admin/       # 老師與管理端元件
│   │       │   │       ├── session-management/  # 課程管理與場租損益監控
│   │       │   │       ├── student-management/  # 學生名冊與票卡效期歷程
│   │       │   │       └── user-management/     # 使用者審核與權限角色管理
│   │       │   └── index.ts         # 唯一對外導出進入點 (@libs/ballet/feature)
│   │       └── project.json
│   └── shared/
│       └── ui/                      # [type:ui, scope:shared]
│           ├── src/
│           │   ├── lib/
│           │   │   └── components/
│           │   │       ├── navbar/            # TDB 極簡導覽列與即時時鐘
│           │   │       ├── signature-pad/     # 貝茲曲線高平滑手寫簽名板
│           │   │       ├── dev-role-switcher/ # 開發除錯角色切換器
│           │   │       └── dismissible-alert/ # 可關閉的錯誤提示橫幅 (role="alert")
│           │   ├── index.ts         # 對外導出進入點 (@libs/shared/ui)
│           │   └── shell.ts         # 急載應用外殼進入點 (@libs/shared/ui/shell)
│           └── project.json
├── nx.json                          # Nx 設定 (defaultBase: main, useDaemonProcess: false)
├── tsconfig.base.json               # Nx 路徑別名映射 (@libs/...)
├── ARCHITECTURE.md                  # 專案架構索引地圖 (本文件)
├── AGENTS.md                        # 本地 Agent 行為規範與 Brain 串接指南
└── package.json
```

---

## 3. Boundary & Coding Rules

1. **Nx Monorepo 依賴邊界規範**：
   - 所有跨模組參照一律使用 `tsconfig.base.json` 的路徑別名：
     - `@libs/ballet/data-access`
     - `@libs/shared/ui`
     - `@libs/shared/ui/shell` (eagerly loaded app shell: navbar、dev-role-switcher；僅導出這兩個元件，避免把 Material datepicker 拉進初始 bundle)
     - `@libs/ballet/feature`
   - 嚴禁越界使用相對路徑跨庫參照（例如 `../../libs/shared/ui`）。
   - 庫標籤 (Tags) 約束：
     - `ballet-data-access`: `type:data-access`, `scope:ballet`
     - `shared-ui`: `type:ui`, `scope:shared`（可被所有 scope 庫或應用參照）
     - `ballet-feature`: `type:feature`, `scope:ballet`（只供 ballet 應用與路由載入）
2. **Angular Signals 架構**：
   - 狀態管理全面使用 `signal` 與 `computed`。
   - 元件 Inputs/Outputs 一律使用 Signal APIs：`input()`, `input.required()`, `output()`。
3. **範本與樣式獨立原則**：
   - 每個元件必須將 HTML 統整至獨立 `.html` 檔案，嚴禁在 `.ts` 內使用 inline template。
   - 每個元件樣式一律使用獨立 `.scss` 檔案。
4. **資料型別集中管理**：
   - 資料模型一律集中於 `libs/ballet/data-access/src/types/` 定義介面，禁止於元件內宣告臨時 any 或重複型別。
5. **防虧損核心業務規則**：
   - **24 小時截止線**：距開課時間 $\ge 24$ 小時請假，出勤狀態為 `leave_advance`，扣抵堂數為 0；不足 24 小時請假，狀態為 `leave_late`，強制扣抵 1 堂以攤提固定場租。
   - **損益平衡門檻**：每堂課固定場租為 \$1,000，每人每堂學費 \$600；師資為學費扣除場租後的結餘（目標師資收入 \$2,500，場租打平 2 人、達標 6 人），最低開班人數門檻為 4 人。當實到人數 $< 4$ 時，系統自動觸發虧損警報，支援老師一鍵順延停課並退還扣堂。打平與達標人數以課堂學費估算；營收依學員扣抵票卡之實付單價（`price_paid / total_count`）計算，查無單價時採課堂學費。已結束課堂（UTC+8 下課時間已到或狀態為 `completed`）只計已出席、逾期請假與缺席；未結束課堂另計待簽到為預估。已取消課堂之營收與淨結餘為 0。每堂合計後四捨五入，全期為各堂之和。
   - **手寫簽名存根**：學員於 iPad 簽到時必須手繪簽名，生成 Base64 PNG 永久綁定該課堂出勤紀錄，供老師後台調閱防範堂數爭議。

### 資料庫環境分流與產品化防護機制 (Database Environment & Safety Guardrails)

- **環境切分 (Environment Isolation)**：
  - `ENVIRONMENT=development`：預設資料庫為 `data/triple_d_ballet.dev.db`，資料庫為空時自動注入 10 筆示範學員，允許呼叫 `/system/reset` 進行重置測試。
  - `ENVIRONMENT=production`：預設資料庫為 `data/triple_d_ballet.prod.db`，僅執行 `Base.metadata.create_all()` 建立資料表結構，嚴格禁止自動注入 Mock 資料。
- **生產安全防護 (Production Guardrails)**：
  - `init_db()`：生產模式下跳過 `seed_mock_data()`。
  - `reset_db()`：生產模式下直接拋出 `RuntimeError`。
  - `POST /api/v1/system/reset`：生產模式下回傳 `HTTP 403 Forbidden`，防止誤刪正式資料。
  - `assert_production_config()`：生產模式下若 `JWT_SECRET` 未設定、為預設值或少於 32 字元，後端於啟動時直接拋出 `RuntimeError` 拒絕啟動。

---

## 4. Local Development & Verification Gates

### 4.1 本地開發服務指令 (Development Servers)

| 指令 | 說明 |
| :--- | :--- |
| `npm start` | 啟動前端 Angular 應用 (`nx serve triple-d-ballet-class`，port 4200) |
| `npm run start:api` | 啟動後端 FastAPI dev 服務 (`nx serve api`，port 8010) |
| `npm run start:all` / `npm run dev` | 透過 Nx `run-many` 同步啟動前後端 dev 服務 (`nx run-many -t serve`) |

### 4.2 品質驗證閘門 (Quality Gates)

所有程式碼變更在提交或合併前，均須通過以下本地驗證指令：

```bash
npm run validate:pr
```

- **驗證項目**：
  1. `npm run build` (`nx build triple-d-ballet-class`)：全域生產模式打包，維持 **0 Errors, 0 Warnings**。
  2. `npm run test:ci` (`nx run-many -t test --watch=false --browsers=ChromeHeadless`)：全專案自動化單元測試全數通過 (**100% SUCCESS**)。

---

## 5. Code Index

| 功能 / 概念 | 對應檔案路徑 |
| :--- | :--- |
| **全域 Design Tokens & 樣式** | [`apps/triple-d-ballet-class/src/styles.scss`](file:///Users/derek.lin/GIT_POOL/triple-d-ballet-class/apps/triple-d-ballet-class/src/styles.scss) |
| **路由設定** | [`apps/triple-d-ballet-class/src/app/app.routes.ts`](file:///Users/derek.lin/GIT_POOL/triple-d-ballet-class/apps/triple-d-ballet-class/src/app/app.routes.ts) |
| **路由守衛 (Auth & Role Guards)** | [`apps/triple-d-ballet-class/src/app/guards/auth.guard.ts`](file:///Users/derek.lin/GIT_POOL/triple-d-ballet-class/apps/triple-d-ballet-class/src/app/guards/auth.guard.ts) |
| **學員與票卡型別** | [`libs/ballet/data-access/src/lib/types/student.type.ts`](file:///Users/derek.lin/GIT_POOL/triple-d-ballet-class/libs/ballet/data-access/src/lib/types/student.type.ts) |
| **使用者與角色型別 (User Types)** | [`libs/ballet/data-access/src/lib/types/user.type.ts`](file:///Users/derek.lin/GIT_POOL/triple-d-ballet-class/libs/ballet/data-access/src/lib/types/user.type.ts) |
| **出勤、課堂與損益型別** | [`libs/ballet/data-access/src/lib/types/attendance.type.ts`](file:///Users/derek.lin/GIT_POOL/triple-d-ballet-class/libs/ballet/data-access/src/lib/types/attendance.type.ts) |
| **手寫簽名板設定型別** | [`libs/ballet/data-access/src/lib/types/signature-pad.type.ts`](file:///Users/derek.lin/GIT_POOL/triple-d-ballet-class/libs/ballet/data-access/src/lib/types/signature-pad.type.ts) |
| **API 介面資料型別合約** | [`libs/ballet/data-access/src/lib/types/api.type.ts`](file:///Users/derek.lin/GIT_POOL/triple-d-ballet-class/libs/ballet/data-access/src/lib/types/api.type.ts) |
| **狀態流與業務核心服務** | [`libs/ballet/data-access/src/lib/services/ballet-state.service.ts`](file:///Users/derek.lin/GIT_POOL/triple-d-ballet-class/libs/ballet/data-access/src/lib/services/ballet-state.service.ts) |
| **前端認證狀態服務 (AuthService)** | [`libs/ballet/data-access/src/lib/services/auth.service.ts`](file:///Users/derek.lin/GIT_POOL/triple-d-ballet-class/libs/ballet/data-access/src/lib/services/auth.service.ts) |
| **前端 HTTP API Client** | [`libs/ballet/data-access/src/lib/services/ballet-api.service.ts`](file:///Users/derek.lin/GIT_POOL/triple-d-ballet-class/libs/ballet/data-access/src/lib/services/ballet-api.service.ts) |
| **課堂計費與營收、可移出本堂之出勤條件（未扣堂之待簽到與提前請假）（前端）** | [`libs/ballet/data-access/src/lib/utils/session-billing.util.ts`](file:///Users/derek.lin/GIT_POOL/triple-d-ballet-class/libs/ballet/data-access/src/lib/utils/session-billing.util.ts) |
| **資料存取層狀態單元測試** | [`libs/ballet/data-access/src/lib/services/ballet-state.service.spec.ts`](file:///Users/derek.lin/GIT_POOL/triple-d-ballet-class/libs/ballet/data-access/src/lib/services/ballet-state.service.spec.ts) |
| **資料存取層 API 單元測試** | [`libs/ballet/data-access/src/lib/services/ballet-api.service.spec.ts`](file:///Users/derek.lin/GIT_POOL/triple-d-ballet-class/libs/ballet/data-access/src/lib/services/ballet-api.service.spec.ts) |
| **手寫簽名板 UI 元件** | [`libs/shared/ui/src/lib/components/signature-pad/`](file:///Users/derek.lin/GIT_POOL/triple-d-ballet-class/libs/shared/ui/src/lib/components/signature-pad/) |
| **簽名板元件單元測試** | [`libs/shared/ui/src/lib/components/signature-pad/signature-pad.component.spec.ts`](file:///Users/derek.lin/GIT_POOL/triple-d-ballet-class/libs/shared/ui/src/lib/components/signature-pad/signature-pad.component.spec.ts) |
| **TDB 極簡導覽列 UI** | [`libs/shared/ui/src/lib/components/navbar/`](file:///Users/derek.lin/GIT_POOL/triple-d-ballet-class/libs/shared/ui/src/lib/components/navbar/) |
| **開發模式角色切換器 UI (Dev Role Switcher)** | [`libs/shared/ui/src/lib/components/dev-role-switcher/`](file:///Users/derek.lin/GIT_POOL/triple-d-ballet-class/libs/shared/ui/src/lib/components/dev-role-switcher/) |
| **可關閉提示橫幅 UI (Dismissible Alert)** | [`libs/shared/ui/src/lib/components/dismissible-alert/`](file:///Users/derek.lin/GIT_POOL/triple-d-ballet-class/libs/shared/ui/src/lib/components/dismissible-alert/) |
| **教室門口 iPad 簽到台** | [`libs/ballet/feature/src/lib/kiosk/`](file:///Users/derek.lin/GIT_POOL/triple-d-ballet-class/libs/ballet/feature/src/lib/kiosk/) |
| **學員個人專區與帳號中心 (Student Portal & Account)** | [`libs/ballet/feature/src/lib/student/student-portal/`](file:///Users/derek.lin/GIT_POOL/triple-d-ballet-class/libs/ballet/feature/src/lib/student/student-portal/) |
| **會員登入頁面 (Login Page)** | [`libs/ballet/feature/src/lib/auth/login/`](file:///Users/derek.lin/GIT_POOL/triple-d-ballet-class/libs/ballet/feature/src/lib/auth/login/) |
| **LINE 授權回呼跳轉頁** | [`libs/ballet/feature/src/lib/auth/auth-callback/`](file:///Users/derek.lin/GIT_POOL/triple-d-ballet-class/libs/ballet/feature/src/lib/auth/auth-callback/) |
| **老師端課程管理** | [`libs/ballet/feature/src/lib/admin/session-management/`](file:///Users/derek.lin/GIT_POOL/triple-d-ballet-class/libs/ballet/feature/src/lib/admin/session-management/) |
| **老師端學生管理** | [`libs/ballet/feature/src/lib/admin/student-management/`](file:///Users/derek.lin/GIT_POOL/triple-d-ballet-class/libs/ballet/feature/src/lib/admin/student-management/) |
| **後台使用者與權限管理 (User Management)** | [`libs/ballet/feature/src/lib/admin/user-management/`](file:///Users/derek.lin/GIT_POOL/triple-d-ballet-class/libs/ballet/feature/src/lib/admin/user-management/) |
| **師資介紹與檔案編輯 (Teacher Profile：多師資切換、角色權限編輯)** | [`libs/ballet/feature/src/lib/teacher-profile/`](file:///Users/derek.lin/GIT_POOL/triple-d-ballet-class/libs/ballet/feature/src/lib/teacher-profile/) |
| **後端 FastAPI 主程式** | [`apps/api/main.py`](file:///Users/derek.lin/GIT_POOL/triple-d-ballet-class/apps/api/main.py) |
| **後端 SQLite 資料庫連線與環境防護** | [`apps/api/database.py`](file:///Users/derek.lin/GIT_POOL/triple-d-ballet-class/apps/api/database.py) |
| **使用者與 LINE 帳號資料模型 (User Model)** | [`apps/api/models/user.py`](file:///Users/derek.lin/GIT_POOL/triple-d-ballet-class/apps/api/models/user.py) |
| **期班學員註冊關聯模型** | [`apps/api/models/course_enrollment.py`](file:///Users/derek.lin/GIT_POOL/triple-d-ballet-class/apps/api/models/course_enrollment.py) |
| **師資檔案資料模型與預設檔案 (`build_default_teacher_profile`)** | [`apps/api/models/teacher_profile.py`](file:///Users/derek.lin/GIT_POOL/triple-d-ballet-class/apps/api/models/teacher_profile.py) |
| **使用者 Pydantic Schema** | [`apps/api/schemas/user.py`](file:///Users/derek.lin/GIT_POOL/triple-d-ballet-class/apps/api/schemas/user.py) |
| **期班學員註冊 Pydantic Schema** | [`apps/api/schemas/course_enrollment.py`](file:///Users/derek.lin/GIT_POOL/triple-d-ballet-class/apps/api/schemas/course_enrollment.py) |
| **認證與授權端點 (Auth Router)** | [`apps/api/routers/auth.py`](file:///Users/derek.lin/GIT_POOL/triple-d-ballet-class/apps/api/routers/auth.py) |
| **帳號密碼登入端點 (`POST /auth/login`) 與管理員帳號啟動回填 (`backfill_admin_account`)** | [`apps/api/routers/auth.py`](file:///Users/derek.lin/GIT_POOL/triple-d-ballet-class/apps/api/routers/auth.py)、[`apps/api/database.py`](file:///Users/derek.lin/GIT_POOL/triple-d-ballet-class/apps/api/database.py) |
| **使用者管理端點 (Users Router)** | [`apps/api/routers/users.py`](file:///Users/derek.lin/GIT_POOL/triple-d-ballet-class/apps/api/routers/users.py) |
| **師資檔案端點 (Teacher Profiles Router：公開讀取、教師 /me 惰性建立、角色鎖定更新)** | [`apps/api/routers/teacher_profiles.py`](file:///Users/derek.lin/GIT_POOL/triple-d-ballet-class/apps/api/routers/teacher_profiles.py) |
| **後端 RESTful 路由群組** | [`apps/api/routers/`](file:///Users/derek.lin/GIT_POOL/triple-d-ballet-class/apps/api/routers/) |
| **後端認證與 Token 服務 (Auth Service)** | [`apps/api/services/auth_service.py`](file:///Users/derek.lin/GIT_POOL/triple-d-ballet-class/apps/api/services/auth_service.py) |
| **密碼雜湊服務 (PBKDF2-SHA256，標準函式庫)** | [`apps/api/services/password_service.py`](file:///Users/derek.lin/GIT_POOL/triple-d-ballet-class/apps/api/services/password_service.py) |
| **師資檔案業務服務 (清單、/me 惰性建立、教師姓名鎖定更新)** | [`apps/api/services/teacher_profile_service.py`](file:///Users/derek.lin/GIT_POOL/triple-d-ballet-class/apps/api/services/teacher_profile_service.py) |
| **後端業務邏輯服務** | [`apps/api/services/`](file:///Users/derek.lin/GIT_POOL/triple-d-ballet-class/apps/api/services/) |
| **課堂計費與營收（後端）** | [`apps/api/services/financial_service.py`](file:///Users/derek.lin/GIT_POOL/triple-d-ballet-class/apps/api/services/financial_service.py) |
| **後端 Pytest 整合測試** | [`apps/api/tests/`](file:///Users/derek.lin/GIT_POOL/triple-d-ballet-class/apps/api/tests/) |

### 5.1 API 存取權限 (API Access Rules)

`/api/v1` 與 `/api` 兩個掛載點規則相同。未帶 token 或 token 無效回 `401`，角色不符回 `403`。相依函式位於 `apps/api/services/auth_service.py`。

| 端點 | 可存取者 | 相依函式 |
| :--- | :--- | :--- |
| `/sessions/*`（含出勤、簽到、請假）、`/courses/*`、`/system/reset` | 教師、管理員 | `require_teacher_or_admin`（router 層級） |
| `POST /system/reconcile-tickets` | 管理員 | `require_admin` |
| `GET /students`、`POST /students`、`PUT` / `DELETE /students/{student_id}` | 教師、管理員 | `require_teacher_or_admin` |
| `GET /students/{student_id}`、`GET /students/{student_id}/attendance` | 教師、管理員；已綁定的學員僅限本人 | `require_staff_or_own_student` |
| `/ticket-packs/*` | 管理員 | `require_admin` |
| `/public/schedule-polls/{token}`、`GET /teacher-profiles`、`GET /teacher-profiles/{profile_id}` | 公開 | 無 |

- 學員查詢他人或不存在的 id 一律回相同的 `403`；學員讀取本人資料時，回應中的 `notes`（教師備註）為 `null`。
- `GET /students/{student_id}/attendance` 回傳該學員的上課歷程，依課堂日期與開始時間由新到舊排序，略過課堂已不存在的紀錄，不含簽名、備註與費用，並帶 `Cache-Control: no-store`。
- `GET /courses/{course_id}/attendance` 一次回傳該期班所有課堂（含已取消）的出勤紀錄，略過學員已不存在之待簽到，依課堂日期、開始時間、學員 id 排序；不含巢狀的學員與票卡資料，但附扣抵票卡 `ticketPackId` 與每堂單價 `unitPrice`（未扣堂為 `null`）；課程不存在回 `404`。
- 課堂名冊、應到人數與營收只依該堂之出勤紀錄 (`attendance_records`)；有期班報名而無該堂紀錄之學員不在名冊上。
- `DELETE /sessions/{session_id}/attendance/{student_id}` 將學員自單一課堂名冊移除並永久刪除該筆紀錄（含簽名），期班報名、其他課堂與票卡不變。僅 `registered`、`leave_advance` 且未扣堂之紀錄可移除：課堂或紀錄不存在回 `404`；已有出勤或扣堂紀錄回 `400`，須先改回待簽到；已取消課堂之出席、逾期請假與缺席紀錄予以保留，亦回 `400`。
- 報名期班僅將學員加入尚未結束之課堂，報名與出勤紀錄於同一次 commit 寫入；對已報名之學員再次報名不會變更任何課堂名冊，移出期班後重新加入則重新登錄。已結束課堂由老師或管理員以「補登本堂學員」個別加入。刪除學員時移除其報名與待簽到，保留已計費與提前請假之紀錄及票卡。
- 期班批次匯入 (`POST /courses/{course_id}/students/batch-import`) 僅在呼叫者為管理員時建立初始票卡；建立失敗的票卡列於回應的 `failedPacks`，學員與報名仍會保留。批次報名 (`.../students/batch`) 將查無的學員 id 列於 `skippedStudentIds`。
- `POST /ticket-packs` 可用相同票卡 `id` 安全重試：同學員、同類型、同總堂數時回傳既有票卡且不變更餘額，否則回 `409`。
- `get_current_user_optional` 回傳的 `User` 已自 session 分離；要修改使用者的端點須重新查詢。
- `apps/api/tests/test_access_control.py` 逐一檢查上述受保護 router 的實際路由，新增端點須同時登錄其權限類別。

---

## 6. Responsive Breakpoint System

Triple Dream Ballet 專案針對教室 iPad 現場與學員/老師手機端實施 3 層響應式版面規範：

| 裝置視區 (Viewport) | 媒體查詢範圍 (Media Query) | 版面模式與設計準則 |
| :--- | :--- | :--- |
| **Mobile (手機端)** | `max-width: 767px` | 單欄堆疊流、底部固定 Tab 導覽列 (`--bottom-tabbar-height: 60px`)、避開安全區域 (Safe Area) |
| **Tablet (平板端 / iPad)** | `min-width: 768px` and `max-width: 1024px` | iPad 教室簽到台模式、雙欄並排網格、頂部精簡導覽列 |
| **Desktop (桌面端)** | `min-width: 1025px` | 完整老師管理後台、多欄儀表板、完整頂部導覽列 |

### Safe Area 與動態視窗高度規範
1. **Dynamic Viewport Height**: 手機全螢幕頁面一律使用 `min-height: 100vh; min-height: 100dvh;` 避免行動瀏覽器網址列伸縮裁切。
2. **Safe Area Insets**: 使用環境變數 Token (`--safe-top`, `--safe-bottom`, `--safe-left`, `--safe-right`)。
3. **懸浮與覆蓋元件安全定位**: 手機端懸浮提示（如 `.toast-card`）或固定操作列，底部距離必須計入底部導覽列與 Home Bar 安全區：
   ```scss
   bottom: calc(var(--safe-bottom, 0px) + var(--bottom-tabbar-height, 60px) + 1rem);
   ```

---

## 7. Database Auto-Migration & Schema Evolution Guide for Agents

本系統採用輕量零相依（Zero-Dependency）的資料庫自動遷移機制，確保開發與生產環境在持續迭代時皆能實現平滑無痛演進（Zero Downtime & Zero Data Loss）。所有維護或擴充資料模型的 Agent 須嚴格遵守以下準則：

### 7.1 Auto-Migration Mechanism (自動遷移機制)

- **啟動自動檢查**：在 [`apps/api/database.py`](file:///Users/derek.lin/GIT_POOL/triple-d-ballet-class/apps/api/database.py) 中，`Metadata.create_all(bind=engine)` 於每次應用程式啟動 (`init_db()`) 時自動執行。
- **欄位差異探測**：針對已存在的資料表，系統透過 `PRAGMA table_info({tablename})` 動態查詢 SQLite 底層現有欄位清單。
- **自動補齊缺漏欄位**：若 Python ORM 類別（`_columns`）宣告的欄位不存在於現有 SQLite 資料表中，系統自動發出：
  ```sql
  ALTER TABLE {tablename} ADD COLUMN {col_name} {sqlite_type};
  ```
- **資料完整性保證**：既有資料表中的所有資料行（Rows）100% 完整保留，不需中斷服務，亦不破壞現有業務資料。

### 7.2 Agent SOP: Adding a New Column to an Existing Model (擴充既有資料表欄位 SOP)

當業務需求需要為既有實體新增屬性時，Agent 須遵循以下三步驟：

1. **Step 1: 更新 ORM Model**
   在 `apps/api/models/<model_name>.py` 中加入新屬性：
   ```python
   new_field = Column(String(), nullable=True, default=None)
   # 或數值型別：
   # count_field = Column(Integer(), nullable=True, default=0)
   ```
   > [!IMPORTANT]
   > **SQLite 限制約束規則**：SQLite 的 `ALTER TABLE ADD COLUMN` 語法要求新增欄位**必須為 `nullable=True` 或具備常數預設值 (`default=...`)**，絕對不可設定為「沒有預設值的 `NOT NULL`」。Agent 在擴充欄位時必須嚴格遵守此規則。

2. **Step 2: 更新 Pydantic Schemas**
   在 `apps/api/schemas/<model_name>.py` 中的 Request / Response Schema 加入新欄位定義，維持 camelCase 序列化合約（使用 `Field(default=..., alias="camelCaseName")` 或專案約定命名規則）。

3. **Step 3: 完成並重啟**
   修改完成！後端應用重啟（無論在本地 Dev 還是生產環境 Docker 容器）時，`init_db()` 會執行 `Metadata.create_all()`，自動探測到新欄位並下達 `ALTER TABLE`。**Agent 無須手寫任何 SQL 遷移腳本，嚴格禁止刪除或重建資料表！**

### 7.3 Agent SOP: Adding a New Table (新增資料表 SOP)

當業務需求需要建立全新資料表時：

1. 定義繼承自 `Base` 的新模型類別，並明確宣告 `__tablename__ = "table_name"`。
2. 確保該模型類別在 `apps/api/database.py` 的 `init_db()` 或 `apps/api/models/__init__.py` 中被引入（Import），以觸發 `Metadata.register()`。
3. 下次系統啟動時，`Metadata.create_all()` 透過 `CREATE TABLE IF NOT EXISTS` 自動建立全新實體資料表。

### 7.4 Production Data Protection Rule for Agents (生產資料防護規則)

- **嚴禁破壞性操作**：在生產環境（`ENVIRONMENT=production`）下，Agent **絕不可**呼叫 `reset_db()` 或執行任何 `DROP TABLE` 破壞性操作。
- **重置端點防護**：`POST /api/v1/system/reset` 於生產環境已內建攔截並一律回傳 `403 Forbidden`，防止任何自動化任務或外部請求誤刪正式營運數據。

### 7.5 Agent SOP: Safe Relational Migration (期班名冊關聯平滑回填 SOP)

當系統架構從「學員與單堂課綁定」演進升級為「學員與期班課程綁定 (`CourseEnrollment`)」時：

1. **冪等回填保證 (`backfill_course_enrollments`)**：
   - 於 `apps/api/database.py` 中實現冪等回填函式，僅供遷移時手動呼叫；`init_db()` 不會執行，避免已移出名冊但保有歷史出勤的學員於重啟後被重新註冊。
   - 透過 `INSERT INTO course_enrollments ... SELECT ... FROM attendance_records a JOIN class_sessions s ... WHERE NOT EXISTS (...)` 語法，將既有出勤紀錄之學員自動補齊為期班註冊。
   - 票卡對帳 `reconcile_student_ticket_packs` 同樣不在啟動時執行，僅由管理員以 `POST /api/v1/system/reconcile-tickets` 手動觸發；執行時會依出勤紀錄重算剩餘堂數，覆寫手動調整的結果，並清空未扣堂紀錄之 `ticket_pack_id`。未記錄扣抵票卡之舊紀錄，其推算單價可能隨之改變。
2. **生產環境零停機、零資料遺失**：
   - 不修改亦不刪除任何既有 `attendance_records` 資料行。
   - 所有歷史手寫簽名 Base64 圖檔、請假申請理由、扣堂紀錄與時間戳記 100% 完整保留。
   - 若學員自期班移出名冊，僅清理尚未履約之 `registered`（待簽到）課堂，已簽名出席或請假之歷史紀錄永不遺失。
3. **師資檔案冪等回填 (`backfill_teacher_profiles`)**：
   - 位於 `apps/api/database.py`，系統啟動時由 `init_db()` 自動執行；以 `build_default_teacher_profile()` 建立預設（林映璇 / Cynthia Lin，id `teacher-1`）檔案。
   - 回填目標（D7）：若存在角色為 `teacher` 之 `usr-teacher` 則指派給該使用者；否則僅在「恰好一位」教師使用者時指派給該教師；零位或兩位以上教師一律不插入（前台顯示空狀態）。
   - 冪等保證：目標使用者已擁有檔案或 id `teacher-1` 已被使用時跳過，重複執行不新增任何資料行。
4. **管理員帳號冪等回填 (`backfill_admin_account`)**：
   - 位於 `apps/api/database.py`，`init_db()` 於每個環境皆會執行，且早於 production early return。
   - 讀取 `ADMIN_USERNAME` / `ADMIN_PASSWORD`；任一為空或密碼少於 8 字元時為 no-op。帳號超過 64 字元或密碼超過 128 字元（登入請求的長度上限）時亦為 no-op，並於 log 輸出警告。
   - 帳號不存在時建立管理員；已存在時確保角色為 `admin`，僅在密碼變更時重新雜湊。
   - 為 `users.username` 的唯一寫入者；並清空 username 與目前 `ADMIN_USERNAME` 不同之其他列的 `password_hash`。
   - `users.username` / `users.password_hash` 不會於任何 API 回應中回傳。

