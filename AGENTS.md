# Agent Rulebook: Triple Dream Ballet (TDB)

本文件定義針對 `triple-d-ballet-class` 專案之 Agent 行為規範與 Brain 治理整合指南。

---

## 1. Central Brain Integration (@brain)

本專案全面受控於 Central Brain 單一真實數據源 (Single Source of Truth, SSOT)：
- **中央大腦根目錄**: `/Users/derek.lin/GIT_POOL/brain`
- **全域規則與生命週期**: [`/Users/derek.lin/GIT_POOL/brain/AGENTS.md`](file:///Users/derek.lin/GIT_POOL/brain/AGENTS.md)
- **技能與代理人索引**: [`/Users/derek.lin/GIT_POOL/brain/skills-index.md`](file:///Users/derek.lin/GIT_POOL/brain/skills-index.md)
- **專案檔案描述 (Profile)**: [`/Users/derek.lin/GIT_POOL/brain/projects/triple-d-ballet-class/profile.md`](file:///Users/derek.lin/GIT_POOL/brain/projects/triple-d-ballet-class/profile.md)
- **代理人交接協議**: [`/Users/derek.lin/GIT_POOL/brain/agents/AGENT_HANDOFF_PROTOCOL.md`](file:///Users/derek.lin/GIT_POOL/brain/agents/AGENT_HANDOFF_PROTOCOL.md)

### 架構導向查閱協議 (Architecture-First Lookup Protocol)
1. 任何後續 Agent 在進行功能擴充、修復或諮詢前，**必須優先讀取本專案之 [`ARCHITECTURE.md`](./ARCHITECTURE.md)** 作為架構地圖。
2. 透過 Module Map 與 Code Index 直接定位關鍵檔案，禁止無目的之全域盲目搜尋。
3. 嚴格遵守工作區隔離原則（嚴禁在下游專案任務期間擅自修改 `brain` 核心庫檔案）。
4. **型別合約先行 (Contract-First)**：任務涉及資料合約、API 或表單欄位時，task.md 須貼上現有 TS 介面原文並附 `file:line`（例：`libs/ballet/data-access/src/lib/types/teacher.type.ts:25-42`）。計畫與審查一律以此欄位清單為準：只能新增欄位，不得改名、合併或刪除既有欄位，除非 task.md 明確要求。計畫與審查引用的既有欄位、方法、型別、CSS class、測試 helper 與測試數須附 `file:line` 且可用 grep 在 repo 中找到；計畫新增的識別字須標明「新增」。

---

## 2. 專案開發與代碼規範 (Local Repository Rules)

### Frontend, Angular & Nx 規範
1. **元件範本分離**：每個元件一律將範本程式碼分離至獨立 `.html` 檔案，嚴禁於 `.ts` 內使用 inline template。
2. **Angular Signal 架構**：元件狀態流與屬性傳遞全面採用 Signal (`signal`, `computed`, `effect`, `input`, `output`)。
3. **型別抽離**：所有 Props 與業務介面統一定義於 `libs/ballet/data-access/src/lib/types/` 目錄。
4. **共用優先與庫邊界原則**：重複使用的 UI 一律收納至 `libs/shared/ui/`（如 `signature-pad`、`navbar`），跨模組引用嚴格採用 `@libs/*` 路徑別名，並維持 library tag 隔離規則。
5. **視覺風格一致性**：嚴格遵循 TDB 簡約高級感規範（安靜奢華 Quiet Luxury、煙燻玫瑰色 `#8e5b69`、冰霧藍灰環境漸層、大圓角懸浮白卡片），嚴禁使用花俏 Emoji 或高飽和度警示色。
6. **條件渲染不留空容器**：以 `@if` 依角色/狀態隱藏容器內子項時，須處理「所有子項皆隱藏」的情況（外層容器一併條件渲染），並為該角色補一個 spec 斷言容器不出現。使用者可清空的文字欄位（如 `studioLocation`、`contactNote`、`englishName`）與清單同理：值為空字串或空陣列時，標籤與外層區塊一併不渲染，並以 spec 斷言。
7. **離線回退只限「無法連線」**：以 API 為準的狀態若有內建預設資料，只有伺服器無法連線（非 `HttpErrorResponse`，或 status 為 0/502/503/504）時才顯示預設值；其他錯誤（4xx、500）顯示空狀態或錯誤訊息，不得以預設資料掩蓋。兩條分支各需一個 spec。
8. **訂閱必須拆除**：`effect()` 內發起的訂閱以 `onCleanup(() => sub.unsubscribe())` 收尾，effect 只追蹤觸發條件（其餘讀取包在 `untracked(...)`）；元件方法內的訂閱使用 `takeUntilDestroyed(this.destroyRef)`。使用 `HttpTestingController` 的 spec 須於 `afterEach` 呼叫 `httpMock.verify()`。
9. **樂觀更新回滾**：樂觀更新於 4xx/500 失敗時，以反向 delta 套用至「目前」狀態，不得還原呼叫前快照（整陣列或單筆皆同），以免覆蓋非同步期間的其他異動；同一筆資料請求進行中時停用其操作按鈕。失敗須在畫面上顯示錯誤（如 `role="alert"`），只寫入未被任何範本讀取的 signal（如 `lastSyncError`）視同靜默還原。spec 須斷言並行異動被保留、錯誤訊息出現於 DOM。
10. **彈窗無障礙與樣式作用域**：新增 `role="dialog" aria-modal="true"` 彈窗時，開啟後以 `afterNextRender` 將焦點移至第一個輸入框（`(keydown.escape)` 綁在未聚焦容器上不會觸發），必填輸入加 `required` 與 `aria-required="true"`。彈窗沿用的既有 class（`.form-group`、`.form-label`、`.label-required`、`.btn-cancel`）須先 grep SCSS 確認未巢狀於其他父層（如 `.edit-card-section`），否則於彈窗作用域補規則；design token 不得自帶與 `styles.scss` 不同的 fallback（如 `var(--btn-radius, 9999px)`，實為 8px）。spec 須斷言開啟後焦點在該輸入框、Escape 關閉彈窗。

### Backend (`apps/api`) 規範
1. **自製 SQLite ORM，非 SQLAlchemy**：`apps/api/database.py` 為自製 ORM。`Column(col_type, primary_key, nullable, default, unique, index, onupdate, foreign_key)` 的外鍵一律用關鍵字 `foreign_key=ForeignKey(...)`（位置參數會落入 `primary_key`），型別用 `String()`/`Text()`/`Integer()` 實例；`SelectQuery` 沒有 `.delete()`，只能 `Session.delete(instance)`；`create_all` 不產生 FK DDL；`commit()` 會 upsert 整個 identity map（含 query 讀出後被修改的物件）。引用任何 ORM API 前，先 grep `database.py` 確認方法存在。
2. **既有資料庫遷移走 backfill**：`init_db()` 只在 `force_seed` 或 Student 為空時呼叫 `seed_mock_data(db)`，且 production 在 seed 前即 return。既有資料的搬移須寫成 `database.py` 內冪等的 `backfill_*`，於 production return 前以 try/except 呼叫，commit 失敗時 `rollback()`（參考 `backfill_course_enrollments`）；seed 不得覆寫 backfill 已指派的資料，並以測試證明。
3. **整數欄位設上限**：Pydantic 整數欄位除 `ge` 外須設合理 `le`，避免超出 SQLite 64-bit 整數而在 commit 時拋 `OverflowError`（500）；補一個 422 測試。
4. **權限收斂須盤點全部寫入路徑**：任務限制「誰能變更 X」時，計畫須以 grep 列出所有會寫入 X 的路徑並附 `file:line`：API 端點（含 batch/import 等間接建立）、呼叫這些端點的前端 state 方法、其 UI 入口與路由 guard。每條路徑標明「鎖定」或「明列排除」；task.md 未涵蓋的路徑須於計畫核准前提請使用者決定，並為每條鎖定路徑補非授權角色的負向測試。
5. **新建主鍵須防碰撞並可回滾**：`Session.commit()` 以 `INSERT ... ON CONFLICT(id) DO UPDATE` 寫入（`database.py:480-484`），新資料主鍵碰撞會靜默覆寫既有列而不報錯。新 id 一律用完整 `uuid.uuid4().hex`（不得截斷如 `[:8]`），或 `add` 前斷言 `db.get(Model, id) is None`；同一請求新增多筆時，`commit()` 包 `try/except: db.rollback(); raise`。
6. **字串欄位以 `StringConstraints` 驗證**：建立請求中須去空白的字串欄位用 `Annotated[str, StringConstraints(strip_whitespace=True, min_length=…, max_length=…)]`，選填者以 `= ""` 預設；不得用 `Optional[str]` 搭配自訂 `.strip()` validator（`null` 會在 validator 拋錯成 500，且 `max_length` 先於 strip 檢查）。範例見 `apps/api/schemas/teacher_profile.py:11-12`；補 `null`、純空白、超長各一個 422 測試。

---

## 3. 品質驗證閘門 (Validation Gate)

任何代碼變更在交付前，必須執行 PR 驗證指令並確保 100% 通過：

```bash
npm run validate:pr
```

- 包含：`nx build triple-d-ballet-class`（0 警告、0 錯誤）與 `nx run-many -t test --watch=false --browsers=ChromeHeadless`（單元測試全數 PASS）。
- 本 repo 目前無 ESLint 設定，`validate:pr` 不含 lint；Nx 庫邊界（含 lazy-load 靜態 import）須由 `frontend-code-reviewer` 人工核對。
- 工作樹常有無關的未提交變更：審查一律以任務檔案清單限定 `git diff <base> -- <files>`，新增的 untracked 檔案需明列；嚴禁 `git add -A`、`git checkout .`。

---

## 4. 推薦指派之專業子代理人 (Subagent Delegation)

- **前端代碼監督員**: `frontend-code-supervisor`（監督 Angular Signals、.html 分離與 SCSS 規範）。
- **品質驗證專案員**: `qa-validator`（執行 Karma 單元測試與 PR 品質驗證）。
- **架構分析員**: `software-analyst`（評估複雜新業務需求與資料合約擴充）。
