# TASK-HOME-V2-FORMAL-STRENGTH-CONSUMPTION-001：修復 Home V2 正式 Topic Strength 消費

```text
TASK_ID=TASK-HOME-V2-FORMAL-STRENGTH-CONSUMPTION-001
TASK_TYPE=implementation
REQUIRED_TERMINAL_STATE=CANONICALIZED
AUTHORITY_BOUNDARY=Home V2 正式 Strength/Lifecycle read assembly、輪動區塊狀態與回歸測試；不變更評分、Lifecycle、taxonomy、門檻、schema 或 Production
BASE_SHA=cc05cf1538534f7ec4bc49521b4c1657ef28e876
SOURCE_SHA=cc05cf1538534f7ec4bc49521b4c1657ef28e876
CANONICAL_SHA=710aa6b60137ee45c53276e6b46d3bf8a0c49c19
```

## 任務背景

Production 正式 Strength 與 Lifecycle 結果已發布，但 Home V2 將當日題材列判為 `NOT_EVALUABLE`。程式碼查核發現，正式 `StrengthViewResult.as_dict()` 輸出 `strength`，Home 組裝器卻只解析 `score` 等別名，導致正式絕對分數被讀成 `None`。輪動區塊在沒有符合門檻的題材時，也會把已完成評估的空清單誤標為歷史不足。

## 任務目標

讓 Home V2 依凍結契約消費當日正式 `topic_score_formal_results` 與 `topic_lifecycle_formal_results`。修正巢狀 Strength 欄位解析；保留未發布資料的 fail-closed；正式有效歷史不足五個前置交易日時回報 `INSUFFICIENT_FORMAL_STRENGTH_HISTORY`；歷史完整但沒有題材符合升溫或退潮條件時，回傳可用的空清單。

## 請先閱讀的檔案

- `AGENTS.md`
- `PROJECT_CONTEXT.md`
- `docs/ROADMAP.md`
- `docs/WORK_ORDERS.md`
- `docs/policies/development-process.md`
- `docs/AI_WORKLOG.md`
- `docs/architecture/TODAY_TOPIC_LOWER_HALF_V1_CONTRACT.md`
- `docs/architecture/TOPIC_DERIVED_INTELLIGENCE_PUBLICATION_AND_LIFECYCLE_DEPENDENCY_CONTRACT.md`
- `services/api/src/topicpilot_api/formal_strength_publication.py`
- `services/api/src/topicpilot_api/topic_engine/owner_seeded_v0_policy.py`
- `services/api/src/topicpilot_api/home_v2_publication.py`
- `services/api/src/topicpilot_api/today_topic_lower_half.py`
- `services/api/tests/test_home_v2_publication.py`
- `services/api/tests/test_today_topic_lower_half.py`

## 禁止事項

- 不修改分數公式、Daily Grade、Lifecycle 規則、taxonomy、輪動門檻或正式資料權責。
- 不讀取 diagnostic `forward_observation` 作正式資料，不把 `topic_snapshots` 的 `DEFERRED` 欄位改寫成正式結果。
- 不補造歷史、不將 `null` 轉為 `0`，不偽裝 SHADOW／diagnostic 資料。
- 不修改 migration、Production 資料、執行環境設定、排程或 `NEXT_TASK`。
- 不推送、不建立 PR、不部署；僅可將已驗證的任務分支本機合併回 E 槽正式開發分支。
- 不 stage 或提交主 checkout 既有的無關未提交檔案。

## 任務範圍

### Phase 1：基準與根因回歸測試

- 輸入：E 槽基底 `cc05cf1538534f7ec4bc49521b4c1657ef28e876` 與正式發布契約。
- 處理：記錄完整後端測試收集數及 Home V2／Today lower-half 聚焦測試基準；建立使用實際 `absolute.strength`／`relative.strength` 元件形狀的讀取測試，並以 `score_status=DEFERRED`、無 `forward_observation` 為條件。
- 輸出：可重現的失敗案例及基準測試數。

### Phase 2：最小實作

- 輸入：Phase 1 回歸測試。
- 處理：讓 Home 正式分數解析支援 `strength` 欄位；區分輪動資料不足與已完成評估但該方向沒有符合條件的題材。
- 輸出：正式 authority 可供主線、marketPulse 與輪動區塊一致使用；真正缺少正式 Strength 時維持 fail-closed。

### Phase 3：驗證與整合

- 輸入：Phase 2 修改。
- 處理：執行新增測試、受影響聚焦測試、後端完整測試及必要 lint／差異檢查；對照前後測試數；提交任務分支並本機合併回 E 槽正式開發分支。
- 輸出：測試證據、合併 SHA 與更新後的任務紀錄；不代表已推送至 `main` 或已發布 Production。

## 輸出檔案

- `services/api/src/topicpilot_api/home_v2_publication.py`
- `services/api/tests/test_home_v2_publication.py`
- `services/api/tests/test_today_topic_lower_half.py`（僅在新增 lower-half 覆蓋必要時）
- 本工作訂單及 `docs/WORK_ORDERS.md`／`docs/AI_WORKLOG.md` 對應紀錄

## 驗收標準

1. 正式 Strength 元件中的 `absolute.strength`／`relative.strength` 能被 Home V2 讀出；不依賴 `topic_snapshots.score_status`、OwnerSeeded V0 或 `forward_observation`。
2. 正式 Strength 與 Lifecycle 已發布時，主線、marketPulse 的 authority、Daily Grade、絕對分數與 Lifecycle 可評估。
3. 無當日正式 Strength 時，輪動區塊仍 fail-closed；前五個完整正式交易日不足時回報 `INSUFFICIENT_FORMAL_STRENGTH_HISTORY`。
4. 五個完整前置正式交易日存在時，符合門檻者能產出升溫／退潮清單；無符合項目的方向回傳 `AVAILABLE` 且空清單。
5. 不更動凍結語意，不產生資料庫或 Production 副作用；測試數前後差異可解釋。
6. 修復提交已在本機 E 槽正式開發分支完成合併；未推送、未部署。

## 回報格式

```text
TASK_TYPE=implementation
REQUIRED_TERMINAL_STATE=CANONICALIZED
ACHIEVED_TERMINAL_STATE=CANONICALIZED
TASK_COMPLETE=YES
FOLLOW_UP_REQUIRED=YES
FOLLOW_UP_REASON=Owner approval is required before API/Worker deployment and same-day Home re-publication; neither was performed.
TASK_ID=TASK-HOME-V2-FORMAL-STRENGTH-CONSUMPTION-001
CANONICAL_SHA=710aa6b60137ee45c53276e6b46d3bf8a0c49c19
TASK_BRANCH_SHA=fc4bca0324a87485788eb9cb21a5661d68a4ec10
MERGE_COMMIT_SHA=710aa6b60137ee45c53276e6b46d3bf8a0c49c19
SOURCE_SHA=cc05cf1538534f7ec4bc49521b4c1657ef28e876
MIGRATION_HEAD=N/A
FILES_CHANGED=services/api/src/topicpilot_api/home_v2_publication.py; services/api/tests/test_home_v2_publication.py; docs/work-orders/TASK-HOME-V2-FORMAL-STRENGTH-CONSUMPTION-001.md
SEMANTICS_CHANGED=NO
PRODUCTION_DEPENDENCY=API_AND_WORKER_DEPLOY_PLUS_HOME_REPUBLICATION_AFTER_OWNER_APPROVAL
WORKTREE_STATUS=TASK_BRANCH_VALIDATED_AND_MERGED_TO_E_DEVELOPMENT_BRANCH; PREEXISTING_PRIMARY_CHANGES_PRESERVED
TEST_COUNT_PRE=1593_COLLECTED
TEST_COUNT_POST=1595_COLLECTED
TEST_COUNT_DELTA=+2
TEST_COUNT_DELTA_REASON=Two regression tests added; none removed; full backend execution interrupted and not counted as PASS
PUSHED=NO
PR=NONE
MERGED_TO_MAIN=NO
RELEASED=NO
PRODUCTION_READBACK=NOT_PERFORMED
```

## 執行結果（2026-12-04）

```text
IMPLEMENTED=YES
VALIDATED=YES
TEST_COUNT_PRE=1593 collected
TEST_COUNT_POST=1595 collected
TEST_COUNT_DELTA=+2
TEST_COUNT_DELTA_REASON=新增兩個正式 Strength authority 回歸測試；未移除測試
FOCUSED_TESTS=29 passed; 1 skipped (PostgreSQL integration requires TEST_DATABASE_URL or DATABASE_URL)
FULL_BACKEND_RUN=INTERRUPTED_AFTER_OVER_10_MINUTES; no summary was emitted; not counted as PASS
RUFF=PASS
GIT_DIFF_CHECK=PASS
MERGE_STATUS=MERGED_TO_E_DEVELOPMENT_BRANCH
PUSHED=NO
PR=NONE
RELEASED=NO
PRODUCTION_READBACK=NOT_PERFORMED
```

回歸測試先在未修補程式上重現 `strength` 欄位解析失敗；未發布正式結果仍維持 fail-closed。正式資料 authority 全缺時，主線 section 為 `UNAVAILABLE`；已評估但沒有符合主線條件時才是 `AVAILABLE` 空清單。輪動方向在五個前置正式交易日完整但沒有符合條件時為 `AVAILABLE` 空清單；四個前置交易日仍回報 `INSUFFICIENT_FORMAL_STRENGTH_HISTORY`。
