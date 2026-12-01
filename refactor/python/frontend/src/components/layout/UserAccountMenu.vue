<template>
    <el-dropdown ref="dropdown" class="user-account-menu" trigger="click" placement="bottom-end" :show-timeout="0" :hide-timeout="0" @keydown.esc.stop="closeDropdown">
        <button ref="triggerButton" class="user-account-menu__trigger" type="button" :aria-label="`用户菜单：${username}`">
            <el-avatar class="user-account-menu__avatar" :size="30" :src="account?.user.avatar || undefined" aria-hidden="true">{{ avatarInitial }}</el-avatar>
            <span class="user-account-menu__username">{{ username }}</span>
            <span class="user-account-menu__arrow" aria-hidden="true">⌄</span>
        </button>
        <template #dropdown>
            <div class="user-account-menu__panel" @keydown.esc.stop="closeDropdown">
                <section class="user-account-menu__identity" aria-label="当前账户信息">
                    <strong>{{ username }}</strong>
                    <template v-if="account">
                        <span>{{ account.user.email || '未提供邮箱' }}</span>
                        <span class="user-account-menu__space">当前空间：{{ account.tenant.name }}</span>
                        <span>空间角色：{{ membershipRole }}</span>
                    </template>
                </section>
                <el-dropdown-menu class="user-account-menu__items">
                    <el-dropdown-item @click="openAccount">账户与空间</el-dropdown-item>
                    <el-dropdown-item divided :disabled="isBusy" @click="handleSignOut">{{ isBusy ? '正在退出…' : '退出登录' }}</el-dropdown-item>
                </el-dropdown-menu>
            </div>
        </template>
    </el-dropdown>
</template>

<script setup lang="ts">
import type { DropdownInstance } from 'element-plus';
import { computed, ref } from 'vue';
import { useRouter } from 'vue-router';
import { useCurrentAccount, useSession } from '../../hooks/useSession';

const router = useRouter();
const { account } = useCurrentAccount();
const { signOut, isLoggingOut } = useSession();
const dropdown = ref<DropdownInstance>();
const triggerButton = ref<HTMLButtonElement>();
const isSubmitting = ref(false);
const isBusy = computed(() => isSubmitting.value || isLoggingOut.value);
const username = computed(() => account.value?.user.username.trim() || '正在确认账户');
const avatarInitial = computed(() => account.value ? Array.from(account.value.user.username.trim())[0]?.toLocaleUpperCase() || '?' : '?');
const membership = computed(() => account.value?.memberships.find(item => item.tenant_id === account.value?.tenant.id));
const membershipRole = computed(() => {
    switch (membership.value?.role) {
        case 'owner': return '所有者';
        case 'admin': return '管理员';
        case 'member': return '成员';
        case 'viewer': return '只读成员';
        default: return membership.value?.role || '无有效成员';
    }
});

/** 关闭传送到布局外的菜单并恢复按钮焦点，不触发移动抽屉的 Escape 处理。 */
function closeDropdown(): void {
    dropdown.value?.handleClose();
    triggerButton.value?.focus();
}

/** 打开现有账户页；成功沿用路由，导航失败交由路由错误处理。@returns 导航结束。 */
async function openAccount(): Promise<void> {
    await router.push('/account');
}

/** 防止退出导航期间重复提交；成功与失败均沿用会话反馈，结束时释放本地忙碌状态。@returns 退出流程结束，异常继续传播。 */
async function handleSignOut(): Promise<void> {
    if (isBusy.value) return;
    isSubmitting.value = true;
    try {
        await signOut();
    } finally {
        isSubmitting.value = false;
    }
}
</script>

<style scoped lang="less">
.user-account-menu {
    flex: none;

    &__trigger {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        min-width: 44px;
        min-height: 44px;
        gap: 8px;
        padding: 4px 8px;
        border: 1px solid transparent;
        border-radius: 8px;
        background: transparent;
        color: var(--el-text-color-primary);
        font: inherit;
        cursor: pointer;

        &:hover { background: var(--wk-feedback-background, var(--el-fill-color-light)); }
        &:focus-visible { outline: 2px solid var(--wk-focus, var(--el-color-primary)); outline-offset: 2px; }
    }

    &__avatar { flex: none; background: var(--el-color-primary-light-9); color: var(--el-color-primary); }
    &__username { max-width: 160px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    &__arrow { color: var(--el-text-color-secondary); }

    &__panel {
        width: min(288px, calc(100vw - 32px));
        color: var(--el-text-color-primary);
    }

    &__identity {
        display: grid;
        gap: 6px;
        padding: 14px 16px;
        border-bottom: 1px solid var(--el-border-color-light);
        color: var(--el-text-color-secondary);
        font-size: 12px;
        line-height: 1.5;
        overflow-wrap: anywhere;

        & strong { color: var(--el-text-color-primary); font-size: 14px; }
    }

    &__space { margin-top: 4px; }
    &__items :deep(.el-dropdown-menu__item) {
        min-height: 40px;
        padding: 6px 16px;

        &:focus-visible { outline: 2px solid var(--el-color-primary); outline-offset: -2px; }
    }

    @media (max-width: 767px) {
        &__username, &__arrow { display: none; }
        &__trigger { padding: 4px; }
    }
}
</style>
