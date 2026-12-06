# TASK-API-TOPIC-OVERVIEW-LIST-PERFORMANCE-001：FastAPI 題材列表效能與 Payload 瘦身

## 任務背景

Production 的 `GET /api/v2/topics?limit=500&offset=0` 回應約 1.27 MB，TTFB 常見 22–24 秒；`GET /api/v2/topic-catalog?limit=500&offset=0` 約 662 KB、TTFB 約 2.7 秒。使用者提供的 payload 拆分顯示，題材 Lifecycle 歷史／證據、Owner-seeded diagnostics、catalog 成分股與正式 Snapshot 詳細欄位占主要體積。

目前正式工作目錄已有其他未提交工作；本任務使用隔離工作樹。GitHub `main` 為 `a06af9b3ec48894564675f66463b6f7bce0013ae`，該 commit 的 tree `64b8d5067f9d1d1f2052f9cd3f216b0c009b48c8` 與來源提交 `79a5dac5f7e847bed56abee5be1ab049e202c04c` 的 tree 完全相同；本工作分支從該相同來源樹建立。Git fetch 在執行環境因 DNS/網路限制失敗，未更新既存 `origin/main` ref。

## 任務目標

1. 移除 `/api/v2/topics` 列表路徑的逐題材 Lifecycle SQL 與逐題材 observation artifact 重讀，改為批次讀取。
2. 為兩支列表 API 提供明確的精簡檢視，保留預設完整回應相容既有客戶端；精簡模式只提供列表必要欄位，完整題材成員／Lifecycle history 仍由完整列表或 detail 路徑依既有契約取得。
3. 為 `/api/v2/topics`、`/api/v2/topic-catalog`、`/api/v2/home` 加入 GZip 與 `ETag`/`Cache-Control` 條件快取；快取依 URL 參數分離，並以回應內容 ETag 反映日資料／物化版本變更。
4. 以測試和可重現的本機量測比較 SQL 次數、回應位元組數及冷／熱請求耗時。未取得 Production 測量證據時，不宣稱 Production P95 已達標。

## 請先閱讀的檔案

- `AGENTS.md`
- `PROJECT_CONTEXT.md`
- `docs/ROADMAP.md`
- `docs/WORK_ORDERS.md`
- `docs/policies/development-process.md`
- `docs/AI_WORKLOG.md`
- `docs/architecture/TODAY_TOPIC_LOWER_HALF_V1_CONTRACT.md`
- `docs/architecture/TOPIC_DERIVED_INTELLIGENCE_PUBLICATION_AND_LIFECYCLE_DEPENDENCY_CONTRACT.md`
- `services/api/src/topicpilot_api/production_read_model_api.py`
- `services/api/src/topicpilot_api/production_read_model.py`
- `services/api/src/topicpilot_api/lifecycle_formal_publication.py`
- `services/api/src/topicpilot_api/topic_strength_lifecycle_read_model.py`
- `services/api/src/topicpilot_api/topic_catalog_api.py`
- `services/api/src/topicpilot_api/topic_catalog.py`
- `services/api/src/topicpilot_api/topic_catalog_schemas.py`
- `services/api/src/topicpilot_api/schemas.py`
- `services/api/src/topicpilot_api/main.py`
- `services/api/tests/test_topic_catalog.py`
- `services/api/tests/test_production_read_model_search.py`
- 兩支列表 API 的既有 OpenAPI／讀取模型測試及相關快取／壓縮實作

## 禁止事項

- 不修改分數公式、Grade 對應、Lifecycle 規則／門檻、題材 taxonomy、正式成分股關係或其計算口徑。
- 不將缺值 `null` 改為 `0`、空字串或推導值；不放寬任何正式發布／權責檢查或 fail-closed 行為。
- 不以 SHADOW、diagnostic、舊 snapshot 或前端推導取代正式資料。
- 不建立 migration，不寫入 Production DB，不回補歷史，不執行舊日期流程。
- 不把完整 `members`、Lifecycle history、evidence、lineage 等重型欄位從原有完整檢視移除；精簡酬載僅於明確 opt-in 模式使用。
- 不修改前端、`NEXT_TASK`、排程、部署設定；本任務未授權 push、PR、merge 或 deploy。
- 不觸碰正式工作目錄中的既存未提交檔案；不使用 `git clean`、強制重設或整批 stash。

## 任務範圍

### Phase 1：基準與根因盤查

**輸入：** 目前已合併的 Topic formal read-model 程式碼、catalog read model、Production 實測值、既有 API/OpenAPI 測試。

**處理：** 記錄精確 source/base SHA；量測測試環境全後端收集數、兩 API SQL 呼叫次數、完整回應 JSON 位元組數、冷／熱請求時間；逐一核實 SQL N+1、Lifecycle history 重建、artifact 目錄掃描、catalog member/snapshot 查詢及序列化成本。無 Production DB／網路時明確標記限制。

**輸出：** 本工作訂單與 `docs/AI_WORKLOG.md` 起始紀錄；修改前量測表與已確認瓶頸。

### Phase 2：最小相容實作

**輸入：** Phase 1 證據與本工作訂單允許修改清單。

**處理：** 以一次正式 Lifecycle 批次查詢取代列表逐筆查詢；將 forward-observation artifacts 一次載入並依題材索引；為 topics/catalog 增加 `view=summary`（預設 `full`），summary 欄位遵照使用者列出的列表必要欄位並保持 null；catalog summary 以批次計數取代完整 members 載入，單題材 detail 維持完整 members；加入 GZip (`minimum_size=1000`) 與指定路徑的 ETag、`Cache-Control: public, max-age=60, stale-while-revalidate=300` 及條件式 304。不得改變發布來源、正式資格或完整檢視內容。

**輸出：** API/schema 實作、回歸與效能測試、必要的精簡量測報告。

### Phase 3：驗證與交接

**輸入：** Phase 2 候選程式碼。

**處理：** 執行前後測試數量與差異、完整/精簡 API schema、OpenAPI、null/fail-closed、query count、payload bytes、gzip、ETag/304、快取標頭及本機 cold/hot benchmark。若 Production post-change 數據需要部署才能取得，列為後續 Owner 核准步驟，不以本機測量代替。

**輸出：** 測試/效能證據、`TEST_COUNT_PRE/POST/DELTA`、差異檢查與明確的 Production 驗證界線；不推送、不合併、不部署。

## 輸出檔案

- `docs/work-orders/TASK-API-TOPIC-OVERVIEW-LIST-PERFORMANCE-001.md`
- `docs/WORK_ORDERS.md`
- `docs/AI_WORKLOG.md`
- 精簡效能報告（若量測可重現且資料足以支持結論）
- 僅限本工作訂單列出的 FastAPI、schema、middleware 與測試檔案

## 驗收標準

1. 預設完整模式與原有 full response model/OpenAPI 合約相容；detail endpoint 保持完整內容。
2. `view=summary` 只省略列表非必要的重型欄位，不改變正式／diagnostic 身分、`null`、發布狀態或 fail-closed 結果。
3. `/api/v2/topics` 107 題材列表沒有逐題材 Lifecycle SQL 或逐題材 artifact-directory scan；保留單題材正式 Lifecycle 歷史的排序與證據語意。
4. `/api/v2/topic-catalog` summary 不載入完整成分股陣列，提供正確成員數與 compact current snapshot；detail 模式完整 members 不變；Snapshot authority 缺失仍依既有方式 fail-closed。
5. GZip、ETag、條件式 304 與指定 `Cache-Control` 僅套用到三個核准的 GET 路徑。
6. 題材 API 既有測試與 OpenAPI 檢查全數通過；回報修改前後 SQL 次數、冷/熱測試時間及 response bytes。未經 Production 實測不得宣稱 Production P95 < 500ms。

## 回報格式

回報根因檔案與函式、修改清單、前後 SQL/耗時/payload 對照、`TEST_COUNT_PRE/POST/DELTA`、本機與 Production 證據界線、工作樹與 commit SHA，以及是否 push/PR/merge/deploy/修改 Production/修改 `NEXT_TASK`。未完成項目需列明 Owner 核准的下一步。

## 任務起始宣告

```text
TASK_ID=TASK-API-TOPIC-OVERVIEW-LIST-PERFORMANCE-001
TASK_TYPE=implementation
REQUIRED_TERMINAL_STATE=VALIDATED
SOURCE_SHA=79a5dac5f7e847bed56abee5be1ab049e202c04c
GITHUB_MAIN_SHA=a06af9b3ec48894564675f66463b6f7bce0013ae
GITHUB_MAIN_TREE=64b8d5067f9d1d1f2052f9cd3f216b0c009b48c8
AUTHORITY_BOUNDARY=FastAPI list read projection, generated OpenAPI/client contract files, response compression/cache headers, and tests only
```

## Execution results

```text
STATUS=IMPLEMENTED; focused validation passed; Production post-change measurements pending deployment
GENERATED_CONTRACT_FILES=packages/api-client/openapi.json; packages/api-client/src/schema.d.ts; apps/web/app/lib/generated-api.d.ts
TOPICS_SQL_BEFORE=108 for the supplied 107-topic page (1 topic query + 107 per-topic Lifecycle queries)
TOPICS_SQL_AFTER=2 (1 topic query + 1 batched formal Lifecycle query)
TOPICS_DIAGNOSTIC_SCANS_BEFORE=107; TOPICS_DIAGNOSTIC_SCANS_AFTER=1 per non-empty page
CATALOG_SQL_BEFORE=4 bounded batch queries; CATALOG_SQL_AFTER=4 bounded batch queries (member detail rows replaced by an aggregate count query in summary view)
TOPICS_FIXTURE=107 topics; full 785763 B / 10.37 ms; summary 60089 B / 7.58 ms; reduction 92.4%; 2 SQL calls
CATALOG_FIXTURE=132 topics / 18 members each; full 760254 B / 5.84 ms; summary 97218 B / 3.35 ms; reduction 87.2%; 4 SQL calls
HTTP_CACHE_FIXTURE=GZip cold 0.492 ms / 71 B; hot 0.036 ms / 71 B; ETag conditional GET 304; synthetic ASGI only
PRODUCTION_BEFORE=Owner-supplied: topics 22-24 s / 1.27 MB; catalog 2.7 s / 662 KB
PRODUCTION_AFTER=NOT_MEASURED; no deployment or Production access was authorized for this task
TEST_COUNT_PRE=1593
TEST_COUNT_POST=1601
TEST_COUNT_DELTA=+8
FOCUSED_TESTS=29 passed; 1 TestClient route integration deselected; OpenAPI drift validation passed; api-client tests 4 passed; relevant web contract tests 5 passed; Ruff passed
TESTCLIENT_BLOCKER=Windows TestClient startup waits in asyncio Proactor _fallback_socketpair.accept under the restricted runner; the affected route test was confirmed with faulthandler and excluded from focused execution
P95_500MS=NOT_CERTIFIED; current fixture timings do not include a live database or Production ingress
GOVERNANCE=No migration, Production DB access, push, PR, merge, deploy, scheduler, or NEXT_TASK change
```

The measured payload/time figures above are deterministic synthetic read-model fixtures and an in-process ASGI cache fixture. They demonstrate the projection and cache deltas, but do not replace post-deployment Production latency and byte measurements.

The default remains `view=full`, and the existing topic detail/catalog detail routes keep their full response shapes. Consumers can opt into `view=summary`. Formal publication checks, deferred `null` values, and fail-closed behavior remain unchanged.
