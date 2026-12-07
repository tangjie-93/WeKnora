<template>
  <section class="knowledge-page">
    <AppPageHeader
      title="知识库"
      description="创建空文档知识库，查看当前验证空间的真实记录。"
    >
      <template #actions>
        <div class="knowledge-page__actions">
          <el-button
            type="primary"
            :disabled="!canCreate || isSubmitting"
            @click="openCreateDialog"
            >创建知识库</el-button
          >
          <template v-if="!accountQuery.isFetching.value && !accountQuery.isPending.value && account">
            <div class="knowledge-page__creator">
              <label for="knowledge-base-creator">创建者</label
              ><el-select
                id="knowledge-base-creator"
                v-model="creator"
                aria-label="按创建者筛选"
                :disabled="isSubmitting"
                @change="syncCreatorQuery"
                ><el-option label="全部" value="all" /><el-option
                  label="我创建的"
                  value="mine" /><el-option
                  label="其他成员创建的"
                  value="others" /></el-select
              >
            </div>
            <el-button :loading="listQuery.isFetching.value" @click="retryList"
              >刷新列表</el-button
            >
          </template>
        </div>
      </template>
    </AppPageHeader>
    <el-skeleton
      v-if="accountQuery.isFetching.value || accountQuery.isPending.value"
      :rows="4"
      animated
      aria-label="正在验证账户与空间"
    />
    <div v-else-if="!account" class="knowledge-page__recovery" role="status">
      <el-alert
        title="暂时无法验证当前账户与空间"
        :description="errorMessage(accountQuery.error.value)"
        type="error"
        :closable="false"
        show-icon
      />
      <div class="knowledge-page__actions">
        <el-button @click="accountQuery.refetch()">重试账户验证</el-button
        ><el-button :loading="isLoggingOut" @click="signOut"
          >退出登录</el-button
        >
      </div>
    </div>
    <template v-else>
      <el-alert
        v-if="submitError && !isDialogOpen"
        class="knowledge-page__notice"
        :title="submitError"
        type="warning"
        :closable="false"
        show-icon
      />
      <p v-if="!canCreateKnowledgeBase" class="knowledge-page__permission">
        当前成员没有创建权限，仅可查看知识库。创建达到容量上限会明确报错；结果未确认时，请选择“全部”并刷新列表核对。
      </p>
      <h2 ref="listHeading" tabindex="-1" class="knowledge-page__list-heading">当前空间知识库</h2>
      <el-skeleton
        v-if="listQuery.isPending.value || listQuery.isFetching.value"
        :rows="5"
        animated
        aria-label="正在读取知识库"
      />
      <div
        v-else-if="listQuery.isError.value"
        class="knowledge-page__recovery"
        role="status"
      >
        <el-alert
          title="知识库列表读取失败，不代表空间为空"
          :description="listQuery.error.value?.message"
          type="error"
          :closable="false"
          show-icon
        /><el-button @click="retryList">重试列表</el-button>
      </div>
      <el-card v-else-if="items.length === 0" shadow="never"
        ><el-empty
          :description="
            creator === 'all' ? '当前空间还没有知识库' : '当前筛选下没有知识库'
          "
          ><el-button
            type="primary"
            :disabled="!canCreate || isSubmitting"
            @click="openCreateDialog"
            >创建空知识库</el-button
          ></el-empty
        ></el-card
      >
      <div v-else class="knowledge-page__list" aria-label="当前空间知识库列表">
        <el-card
          v-for="item in items"
          :key="item.id"
          class="knowledge-page__item"
          shadow="never"
        >
          <RouterLink
            class="knowledge-page__card-link"
            :to="{ name: 'knowledge-base-detail', params: { id: item.id }, query: { creator } }"
            :aria-labelledby="`knowledge-card-title-${item.id}`"
            @click.capture="guardCardTextSelection"
          >
            <header class="knowledge-page__card-heading">
              <span class="knowledge-page__card-icon" aria-hidden="true">▤</span>
              <div class="knowledge-page__card-title">
                <h2 :id="`knowledge-card-title-${item.id}`" :title="item.name">{{ item.name }}</h2>
                <span class="knowledge-page__card-type">文档知识库</span>
              </div>
            </header>
            <p class="knowledge-page__description">{{ item.description || "未填写描述" }}</p>
            <p class="knowledge-page__model-state">
              <span>文本嵌入：{{ bindingLabel(item.model_bindings.embedding) }}</span>
              <span>摘要／知识问答：{{ bindingLabel(item.model_bindings.summary) }}</span>
              <span>向量引擎不可用</span>
            </p>
            <dl class="knowledge-page__counts">
              <div><dt>文档</dt><dd>{{ item.knowledge_count }}</dd></div>
              <div><dt>分块</dt><dd>{{ item.chunk_count }}</dd></div>
              <div><dt>处理中</dt><dd>{{ item.processing_count }}</dd></div>
              <div><dt>共享</dt><dd>{{ item.share_count }}</dd></div>
            </dl>
            <footer class="knowledge-page__card-footer">
              <span class="knowledge-page__card-creator">创建者：{{ item.creator_name || item.creator_id || "未提供" }}</span>
              <time :datetime="item.updated_at">更新于 {{ formatDate(item.updated_at) }}</time>
              <span class="knowledge-page__card-arrow" aria-hidden="true">→</span>
            </footer>
          </RouterLink>
          <KnowledgeBaseActionsMenu
            v-if="canEditItem(item)"
            class="knowledge-page__card-menu"
            :resource-i-d="item.id"
            :name="item.name"
            :can-edit="!isDialogOpen && !isSubmitting && !selectedResource"
            :can-delete="canDeleteItem(item) && !isDialogOpen && !isSubmitting && !selectedResource"
            :active="selectedResource?.resourceID === item.id"
            @edit="selectResource"
            @delete="selectDeleteResource"
            @trigger-change="registerTrigger"
          />
        </el-card>
      </div>
      <CreateKnowledgeBaseDialog
        :key="dialogScope"
        v-model="isDialogOpen"
        :scope="dialogScope"
        :is-submitting="isSubmitting"
        :submit-error="submitError"
        :can-create="canCreate"
        :submit="submit"
      />
    </template>
    <p v-if="editFeedback" class="knowledge-page__notice" role="status" aria-live="polite">{{ editFeedback }}</p>
    <KnowledgeBaseListEditorHost
      v-if="selectedResource && selectedResource.action !== 'delete'"
      :key="selectionSequence"
      :selection="selectedResource"
      :is-selection-current="isSelectionCurrent"
      :refresh-list="refreshSelectedList"
      @release="releaseSelection"
    />
    <DeleteKnowledgeBaseDialog
      v-if="selectedResource?.action === 'delete'"
      :key="selectionSequence"
      :selection="selectedResource"
      :is-selection-current="isSelectionCurrent"
      :refresh-list="refreshSelectedList"
      @release="releaseSelection"
    />
    <el-collapse class="knowledge-page__explanation"
      ><el-collapse-item title="本次操作如何工作？" name="call-chain"
        ><p>以下是代码调用关系说明，不是实时运行追踪。</p>
        <KnowledgeOperationFlow /></el-collapse-item
      ></el-collapse
    >
  </section>
</template>

<script setup lang="ts">
import type { KnowledgeBaseModelBinding, KnowledgeBaseCreator, KnowledgeBaseListFocusReceipt, KnowledgeBaseListSelection, KnowledgeBaseQueryKey, KnowledgeBaseView } from "../../types/knowledge-bases";
import { computed, nextTick, onBeforeUnmount, ref, shallowRef, toRaw, watch } from "vue";
import { useQueryClient } from "@tanstack/vue-query";
import { useSessionStore } from "../../stores/session";
import KnowledgeBaseActionsMenu from "./components/KnowledgeBaseActionsMenu.vue";
import DeleteKnowledgeBaseDialog from "./components/DeleteKnowledgeBaseDialog.vue";
import { isKnowledgeBaseDeleted } from "../../api/knowledge-base-write-state";
import KnowledgeBaseListEditorHost from "./components/KnowledgeBaseListEditorHost.vue";
import { RouterLink, useRoute, useRouter } from "vue-router";
import { ElMessage } from "element-plus";
import AppPageHeader from "../../components/layout/AppPageHeader.vue";
import CreateKnowledgeBaseDialog from "./components/CreateKnowledgeBaseDialog.vue";
import KnowledgeOperationFlow from "./components/KnowledgeOperationFlow.vue";
import { errorMessage } from "../../api/client";
import { useKnowledgeBases } from "../../hooks/useKnowledgeBases";
import { useSession } from "../../hooks/useSession";

/** 三态仅表示配置，不声明连接或引擎就绪。@param binding 安全投影。@returns 展示标签。 */
function bindingLabel(binding: KnowledgeBaseModelBinding): string {
  return binding.status === 'unconfigured' ? '未配置' : binding.status === 'unavailable' ? '配置不可用'
    : `${binding.model.display_name || binding.model.name} · 已配置但未检测`;
}
const route = useRoute();
const router = useRouter();
/** 规范化当前地址中的创建者筛选，排除多值和未知值。@returns 合法单值筛选，缺省或非法时返回 all。 */
const routeCreator = computed<KnowledgeBaseCreator>(() =>
  route.query.creator === "mine" || route.query.creator === "others"
    ? route.query.creator
    : "all",
);
const {
  account,
  accountQuery,
  listQuery,
  items,
  canCreate: canCreateKnowledgeBase,
  creator,
  submit,
  isSubmitting,
  submitError,
  retryList,
  clearDraftState,
} = useKnowledgeBases();
const { signOut, isLoggingOut } = useSession();
const isDialogOpen = ref(false);
const dialogScope = computed(() =>
  account.value
    ? JSON.stringify([store.epoch, account.value.user.id, account.value.tenant.id, account.value.memberships, creator.value])
    : "no-verified-account",
);

const store = useSessionStore();
const queryClient = useQueryClient();
const listHeading = ref<HTMLHeadingElement>();
const selectedResource = shallowRef<KnowledgeBaseListSelection>();
/** 创建与编辑/删除选择共用互斥槽，保留原按钮权限绑定。@returns 当前可创建状态。 */
const canCreate = computed(() => canCreateKnowledgeBase.value && !selectedResource.value);
const selectionSequence = ref(0);
const contextGeneration = ref(0);
const editFeedback = ref("");
const triggers = new Map<string, HTMLButtonElement>();
let disposed = false;
let canRestoreFocus = false;
let refreshingToken: symbol | undefined;
let listRefreshGeneration = 0;
/** 当前有效账户与路由上下文；暂时 me 不可用也使旧选择永久失效。@returns 是否可发起列表编辑。 */
const editIdentityReady = computed(() => !disposed && !!store.accessToken && !store.pendingLogout
  && route.name === "knowledge-bases" && accountQuery.isSuccess.value && !accountQuery.isFetching.value
  && !!account.value?.user.is_active && !!account.value.user.id && account.value.tenant.id > 0
  && account.value.tenant.status === "active" && account.value.tenant.deleted_at === null);
const selectionContext = computed(() => JSON.stringify([store.epoch, editIdentityReady.value,
  account.value?.user.id, account.value?.tenant.id, account.value?.memberships,
  creator.value, routeCreator.value, route.name]));
/** 列表数据只用于菜单预显，最终权限仍由最新授权详情及服务端独立核对。@param item 当前卡片。@returns 是否显示编辑菜单。 */
function canEditItem(item: KnowledgeBaseView): boolean {
  const current = account.value;
  return editIdentityReady.value && !!current && item.tenant_id === current.tenant.id
    && current.memberships.some(member => member.tenant_id === current.tenant.id
      && (["owner", "admin"].includes(member.role)
        || member.role === "contributor" && !!item.creator_id && item.creator_id === current.user.id));
}
/** 删除仅供当前可信空间 owner/admin，不以创建者或系统管理员绕过。@param item 当前卡片。@returns 是否允许删除入口。 */
function canDeleteItem(item: KnowledgeBaseView): boolean {
  return canEditItem(item) && !!account.value?.memberships.some(member =>
    member.tenant_id === account.value?.tenant.id && ["owner", "admin"].includes(member.role));
}
/** 删除与编辑共用唯一选择槽，不在已有选择时替换意图。@param resourceID 目标。@param trigger 原按钮。 */
function selectDeleteResource(resourceID: string, trigger: HTMLButtonElement): void {
  const item = settledList()?.find(entry => entry.id === resourceID);
  if (!item || !canDeleteItem(item) || selectedResource.value) return;
  selectResource(resourceID, trigger, "delete");
}
/** 保持精确当前身份筛选键，不取消其他资源查询。@returns 当前列表键。 */
function currentListKey(): KnowledgeBaseQueryKey {
  return ["knowledge-bases", store.epoch, account.value?.user.id || "", account.value?.tenant.id || 0, creator.value];
}
/** 先订阅观察器字段，再核对当前缓存原始引用；loading 暂空不是资源消失。@returns 当前已结算的真实列表，否则 undefined。 */
function settledList(): KnowledgeBaseView[] | undefined {
  const observed = { status: listQuery.status.value, fetchStatus: listQuery.fetchStatus.value,
    data: toRaw(listQuery.data.value), updated: listQuery.dataUpdatedAt.value,
    error: toRaw(listQuery.error.value), errorUpdated: listQuery.errorUpdatedAt.value };
  const state = queryClient.getQueryState<KnowledgeBaseView[]>(currentListKey());
  if (!editIdentityReady.value || !state || state.status !== "success" || state.fetchStatus !== "idle"
    || observed.status !== state.status || observed.fetchStatus !== state.fetchStatus
    || observed.updated !== state.dataUpdatedAt || observed.errorUpdated !== state.errorUpdatedAt
    || observed.error !== toRaw(state.error) || observed.data !== toRaw(state.data)) return undefined;
  return state.data;
}
/** 捕获按钮精确映射；卡片隐藏卸载时注销，不以数组位置替代。@param id 资源标识。@param trigger 当前按钮。 */
function registerTrigger(id: string, trigger: HTMLButtonElement | undefined): void {
  if (trigger) triggers.set(id, trigger);
  else triggers.delete(id);
}
/** 核对选择令牌、身份空间、筛选与代际，防止同周期 ABA 和旧 release。@param selection 捕获选择。@returns 是否当前有效。 */
function isSelectionCurrent(selection: Readonly<KnowledgeBaseListSelection>): boolean {
  return editIdentityReady.value && selectedResource.value?.token === selection.token
    && selection.epoch === store.epoch && selection.userID === account.value?.user.id
    && selection.tenantID === account.value?.tenant.id && selection.creator === creator.value
    && selection.contextGeneration === contextGeneration.value;
}
/** 新选择同步使旧宿主失效；只保存 ID 和归属，不复制卡片或草稿。@param resourceID 资源标识。@param trigger 原卡按钮。@param action 共用槽中的编辑或删除动作。 */
function selectResource(resourceID: string, trigger: HTMLButtonElement, action: "edit" | "delete" = "edit"): void {
  const item = settledList()?.find(entry => entry.id === resourceID);
  const current = account.value;
  if (!current || !item || !canEditItem(item) || selectedResource.value || isSubmitting.value || isDialogOpen.value
    || triggers.get(resourceID) !== trigger || !trigger.isConnected || trigger.disabled) return;
  selectedResource.value = undefined;
  refreshingToken = undefined;
  selectionSequence.value += 1;
  editFeedback.value = "";
  canRestoreFocus = true;
  isDialogOpen.value = false;
  selectedResource.value = { action, token: Symbol("knowledge-list-selection"), resourceID, epoch: store.epoch,
    userID: current.user.id, tenantID: current.tenant.id, creator: creator.value, contextGeneration: contextGeneration.value };
}
/** 原列表单次真重查以精确查询的网络事件和更新计数证明，允许结构共享同数组／同毫秒；失败或失效不确认，始终释放本订阅。@param selection 原选择。@returns 当前读取及观察器结算均确认才为 true，不代表未知写已成功。 */
async function refreshSelectedList(selection: Readonly<KnowledgeBaseListSelection>): Promise<boolean> {
  if (!isSelectionCurrent(selection) || isSubmitting.value || refreshingToken) return false;
  const key = currentListKey();
  const context = contextGeneration.value;
  const generation = ++listRefreshGeneration;
  const cache = queryClient.getQueryCache();
  let unsubscribe: (() => void) | undefined;
  refreshingToken = selection.token;
  /** 选择、身份筛选、精确键和本地刷新代际共同归属，旧 finally 不清新锁。@returns 本次读取是否仍当前。 */
  function ownsRefresh(): boolean {
    return isSelectionCurrent(selection) && contextGeneration.value === context
      && listRefreshGeneration === generation && refreshingToken === selection.token
      && !isSubmitting.value && currentListKey().every((part, index) => part === key[index]);
  }
  try {
    await queryClient.cancelQueries({ queryKey: key, exact: true });
    if (!ownsRefresh()) return false;
    const query = cache.find({ queryKey: key, exact: true });
    if (!query) return false;
    const baseSuccessCount = query.state.dataUpdateCount;
    const baseErrorCount = query.state.errorUpdateCount;
    if (!Number.isSafeInteger(baseSuccessCount) || baseSuccessCount < 0
      || !Number.isSafeInteger(baseErrorCount) || baseErrorCount < 0) return false;
    let fetchSeen = false;
    let successSeen = false;
    let invalid = false;
    let successCount = baseSuccessCount;
    /** 只观察本 Query 在预取消后的 fetch→非手工 success；移除、替换、重复、取消恢复或错误一律拒绝。@param event 查询缓存事件。 */
    unsubscribe = cache.subscribe(event => {
      if (event.query !== query) return;
      if (!ownsRefresh() || cache.find({ queryKey: key, exact: true }) !== query
        || event.query.queryKey.length !== key.length
        || event.query.queryKey.some((part: unknown, index: number) => part !== key[index])) { invalid = true; return; }
      if (event.type === "removed") { invalid = true; return; }
      const state = query.state;
      if (state.errorUpdateCount !== baseErrorCount || state.dataUpdateCount < baseSuccessCount) {
        invalid = true;
        return;
      }
      if (event.type !== "updated") return;
      switch (event.action.type) {
        case "fetch":
          if (fetchSeen || successSeen || state.fetchStatus !== "fetching"
            || state.dataUpdateCount !== baseSuccessCount) invalid = true;
          fetchSeen = true;
          break;
        case "success":
          if (!fetchSeen || successSeen || event.action.manual === true
            || state.dataUpdateCount !== baseSuccessCount + 1 || state.fetchStatus !== "idle") invalid = true;
          successSeen = true;
          successCount = state.dataUpdateCount;
          break;
        case "error":
          invalid = true;
          break;
        case "setState":
          if (fetchSeen || state.dataUpdateCount !== baseSuccessCount || state.fetchStatus !== "idle") invalid = true;
          break;
        default:
          if (state.dataUpdateCount !== (successSeen ? successCount : baseSuccessCount)) invalid = true;
      }
    });
    await retryList();
    if (!ownsRefresh()) return false;
    await nextTick();
    if (!ownsRefresh() || cache.find({ queryKey: key, exact: true }) !== query) return false;
    return !invalid && fetchSeen && successSeen && query.state.dataUpdateCount === successCount
      && successCount === baseSuccessCount + 1 && query.state.errorUpdateCount === baseErrorCount
      && settledList() !== undefined;
  } catch {
    return false;
  } finally {
    unsubscribe?.();
    if (ownsRefresh()) refreshingToken = undefined;
  }
}
/** 接纳唯一当前 release 后废弃选择；返焦凭据不含实体，等待中有新意图即失效。@param token 原选择令牌。@param feedback 安全反馈。 */
function releaseSelection(token: symbol, feedback: string): void {
  const selection = selectedResource.value;
  if (!selection || selection.token !== token || !isSelectionCurrent(selection)) return;
  const receipt: KnowledgeBaseListFocusReceipt = { selection, selectionSequence: selectionSequence.value,
    contextGeneration: contextGeneration.value, allowed: canRestoreFocus,
    heading: selection.action === "delete" && (isKnowledgeBaseDeleted(JSON.stringify([selection.epoch,
      selection.userID, selection.tenantID, selection.resourceID])) || !settledList()?.some(item => item.id === selection.resourceID)) };
  selectedResource.value = undefined;
  refreshingToken = undefined;
  editFeedback.value = feedback;
  void restoreSelectionFocus(receipt);
}
/** 列表 DOM 重建后仍只能返同 ID 当前按钮；用户已移焦或有新选择时不抢焦。@param receipt 当次关闭回执。@returns 过期或不存在原卡时静默放弃。 */
async function restoreSelectionFocus(receipt: KnowledgeBaseListFocusReceipt): Promise<void> {
  await nextTick();
  const selection = receipt.selection;
  if (disposed || !receipt.allowed || !canRestoreFocus || !editIdentityReady.value || selectedResource.value
    || selectionSequence.value !== receipt.selectionSequence || contextGeneration.value !== receipt.contextGeneration
    || store.epoch !== selection.epoch || account.value?.user.id !== selection.userID
    || account.value?.tenant.id !== selection.tenantID || creator.value !== selection.creator) return;
  const item = settledList()?.find(entry => entry.id === selection.resourceID);
  const trigger = triggers.get(selection.resourceID);
  const active = document.activeElement;
  if (active && active !== document.body && active !== trigger
    && !active.closest(".knowledge-base-list-editor-host, .delete-knowledge-base-dialog")) return;
  if (receipt.heading) {
    canRestoreFocus = false;
    listHeading.value?.focus({ preventScroll: true });
    return;
  }
  if (!item || !canEditItem(item) || !trigger?.isConnected || trigger.disabled) return;
  canRestoreFocus = false;
  trigger.focus({ preventScroll: true });
}
/** 用户主动把焦点放到其他卡片或控件后永久废弃本次返焦意图。@param event 原生焦点进入。 */
function trackSelectionFocus(event: FocusEvent): void {
  const selection = selectedResource.value;
  const target = event.target;
  if (!selection || !(target instanceof HTMLElement) || target === document.body) return;
  const trigger = triggers.get(selection.resourceID);
  if (target.closest(".knowledge-base-list-editor-host, .delete-knowledge-base-dialog") || target === trigger
    || target.closest<HTMLElement>(".knowledge-base-actions-menu, .knowledge-base-actions-menu__panel")?.dataset.resourceId === selection.resourceID) return;
  canRestoreFocus = false;
}
document.addEventListener("focusin", trackSelectionFocus, true);
/** 身份、角色、筛选与路由变化同步废弃旧选择及回执，恢复后须新菜单意图。 */
watch(selectionContext, () => {
  contextGeneration.value += 1;
  selectedResource.value = undefined;
  refreshingToken = undefined;
  canRestoreFocus = false;
  editFeedback.value = "";
}, { flush: "sync" });
/** 只在当前成功结算的真实列表判定消失或权限变化；成功收尾刷新由宿主保留写结果。 */
watch(() => settledList(), result => {
  const selection = selectedResource.value;
  if (!selection || selection.action === "delete" || !result || !isSelectionCurrent(selection) || refreshingToken === selection.token) return;
  const item = result.find(entry => entry.id === selection.resourceID);
  if (!item || !canEditItem(item)) {
    canRestoreFocus = false;
    releaseSelection(selection.token, "该资源已不在当前可编辑列表，请重新核对。");
  }
}, { flush: "sync" });
/** 卸载同步失效，清理按钮引用和用户焦点监听，不清资源写注册。 */
onBeforeUnmount(() => {
  disposed = true;
  contextGeneration.value += 1;
  selectedResource.value = undefined;
  canRestoreFocus = false;
  triggers.clear();
  document.removeEventListener("focusin", trackSelectionFocus, true);
});

/** 同步地址中的合法单值筛选；初次进入、刷新与前后退均以当前地址为准。@param value 规范化筛选。 */
function restoreCreator(value: KnowledgeBaseCreator): void {
  if (creator.value !== value) creator.value = value;
}

/** 将用户筛选写入固定列表路由，仅替换 creator 并保留其他列表参数；失败恢复地址对应的筛选并显示提示。@returns 导航结束，不向事件处理器抛错。 */
async function syncCreatorQuery(): Promise<void> {
  if (route.name !== "knowledge-bases" || route.query.creator === creator.value) return;
  const selected = creator.value;
  try {
    await router.replace({ name: "knowledge-bases", query: { ...route.query, creator: selected } });
  } catch {
    if (route.name !== "knowledge-bases" || creator.value !== selected) return;
    restoreCreator(routeCreator.value);
    ElMessage.error("筛选地址更新失败，请重试。");
  }
}

watch(routeCreator, restoreCreator, { immediate: true, flush: "sync" });

/** 打开新草稿；清理旧提示但不解除数据层未确认写入保护。 */
function openCreateDialog(): void {
  if (!canCreate.value || isSubmitting.value || selectedResource.value) return;
  selectedResource.value = undefined;
  refreshingToken = undefined;
  selectionSequence.value += 1;
  canRestoreFocus = false;
  editFeedback.value = "";
  clearDraftState();
  isDialogOpen.value = true;
}

/** 仅阻止本卡文字选区产生的未修饰指针主键点击，保留原生 Enter、修饰键及新标签导航。@param event 块级真实链接的捕获点击。 */
function guardCardTextSelection(event: MouseEvent): void {
  if (event.detail <= 0 || event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
  const anchor = event.currentTarget;
  const selection = window.getSelection();
  if (!(anchor instanceof HTMLAnchorElement) || !selection || selection.isCollapsed) return;
  for (let index = 0; index < selection.rangeCount; index += 1) {
    try {
      if (!selection.getRangeAt(index).intersectsNode(anchor)) continue;
      event.preventDefault();
      event.stopPropagation();
      return;
    } catch {
      // 选区边界可能已随列表 DOM 更新失效，不让失效 Range 打断其他原生链接行为。
    }
  }
}

/** 将真实服务端时间转为本地显示，不用当前时间填补缺失值。@param value 服务端时间。@returns 可读时间或原始值。 */
function formatDate(value: string | null): string {
  if (!value) return "未提供";
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? value
    : new Intl.DateTimeFormat("zh-CN", {
        dateStyle: "medium",
        timeStyle: "short",
      }).format(date);
}

watch(
  dialogScope,
  () => {
    isDialogOpen.value = false;
  },
  { flush: "sync" },
);
watch(
  isDialogOpen,
  (visible) => {
    if (!visible && isSubmitting.value) clearDraftState();
  },
  { flush: "sync" },
);
</script>

<style scoped lang="less">
.knowledge-page {
  container-type: inline-size;
  min-width: 0;
  overflow-wrap: anywhere;

  & :deep(.app-page-header) {
    flex-wrap: wrap;
    align-items: center;
  }
  & :deep(.app-page-header__actions) {
    flex-shrink: 1;
    min-width: 0;
    max-width: 100%;
  }
  &__list-heading { font-size: 16px; margin: 0 0 12px; }
  &__notice,
  &__permission {
    margin-bottom: 12px;
  }
  &__actions {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px;
  }
  &__actions .el-select {
    width: 154px;
  }
  &__creator {
    display: flex;
    flex: none;
    align-items: center;
    gap: 8px;
  }
  &__actions .el-button + .el-button {
    margin-left: 0;
  }
  &__recovery {
    display: grid;
    gap: 12px;
    justify-items: start;
  }
  &__recovery .el-alert {
    width: 100%;
  }
  &__permission {
    color: var(--el-text-color-secondary);
    font-size: 12px;
    line-height: 1.6;
  }
  &__list {
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    gap: 12px;

    @container (min-width: 640px) {
      grid-template-columns: repeat(2, minmax(0, 1fr));
    }
    @container (min-width: 960px) {
      grid-template-columns: repeat(3, minmax(0, 1fr));
    }
    @container (min-width: 1280px) {
      grid-template-columns: repeat(4, minmax(0, 1fr));
    }
  }
  &__item {
    position: relative;
    min-width: 0;
    transition: border-color 0.15s ease;

    &:hover { border-color: var(--el-color-primary-light-5); }
    &.el-card :deep(.el-card__body) { padding: 0; }
  }
  &__card-link {
    display: block;
    box-sizing: border-box;
    min-height: 100%;
    padding: 20px;
    color: var(--el-text-color-primary);
    text-decoration: none;
    user-select: text;
    cursor: pointer;

    &:focus-visible { outline: 2px solid var(--el-color-primary); outline-offset: -3px; border-radius: var(--el-border-radius-base); }
  }
  // 在卡片链接祖先上覆盖全局 hover 装饰，不影响普通链接或依赖子元素消除下划线。
  & .knowledge-page__item a.knowledge-page__card-link[href] {
    &:hover,
    &:focus-visible,
    &:active,
    &:visited { text-decoration: none; }
  }
  &__card-menu { position: absolute; z-index: 1; top: 10px; right: 10px; }
  &__card-heading { display: flex; align-items: flex-start; gap: 10px; padding-right: 40px; }
  &__card-icon {
    flex: none;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 36px;
    height: 36px;
    border-radius: 8px;
    background: var(--el-color-primary-light-9);
    color: var(--el-color-primary);
    font-size: 23px;
  }
  &__card-title {
    min-width: 0;
    flex: 1;

    & h2 { margin: 0 0 5px; font-size: 17px; font-weight: 600; line-height: 1.5; overflow-wrap: anywhere; }
  }
  &__card-type { color: var(--el-text-color-secondary); font-size: 12px; }
  &__description {
    display: -webkit-box;
    -webkit-box-orient: vertical;
    -webkit-line-clamp: 2;
    line-clamp: 2;
    overflow: hidden;
    min-height: 3.2em;
    margin: 16px 0 12px;
    white-space: pre-wrap;
    overflow-wrap: anywhere;
    color: var(--el-text-color-regular);
    font-size: 13px;
    line-height: 1.6;
  }
  &__model-state { display: flex; flex-wrap: wrap; gap: 4px 12px; margin: 0; color: var(--el-text-color-secondary); font-size: 12px; line-height: 1.6; }
  &__counts {
    display: grid;
    grid-template-columns: repeat(4, minmax(0, 1fr));
    gap: 10px;
    margin: 18px 0;

    & dt { margin-bottom: 5px; color: var(--el-text-color-secondary); font-size: 12px; }
    & dd { margin: 0; color: var(--el-text-color-primary); font-size: 18px; font-weight: 600; font-variant-numeric: tabular-nums; overflow-wrap: anywhere; }
  }
  &__card-footer {
    display: grid;
    grid-template-columns: minmax(0, 1fr) auto;
    gap: 6px 10px;
    align-items: center;
    padding-top: 12px;
    border-top: 1px solid var(--el-border-color-lighter);
    color: var(--el-text-color-secondary);
    font-size: 12px;
    line-height: 1.6;

    & time { grid-column: 1; min-width: 0; overflow-wrap: anywhere; }
  }
  &__card-creator { min-width: 0; overflow-wrap: anywhere; }
  &__card-arrow { grid-column: 2; grid-row: 1 / 3; color: var(--el-text-color-secondary); font-size: 20px; }
  &__explanation {
    margin-top: 16px;
    line-height: 1.7;

    & :deep(.el-collapse-item__header),
    & :deep(.el-collapse-item__content) {
      box-sizing: border-box;
      padding-left: 16px;
      padding-right: 16px;
    }
  }
  & :deep(.el-card__body) {
    padding: 16px;
  }
  & :deep(.el-alert__content) {
    min-width: 0;
  }
  & :deep(.el-alert__title) {
    overflow-wrap: anywhere;
  }

  @media (max-width: 767px) {
    & :deep(.app-page-header) {
      flex-direction: column;
      align-items: flex-start;
    }
    &__counts { grid-template-columns: repeat(2, minmax(0, 1fr)); }
    &__card-link { padding: 16px; }
  }
}
</style>
