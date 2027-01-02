import type { Page } from '@playwright/test';
import { expect, settle, test, volatile, FIXED_NOW, type Theme } from './demo';

// Full-window screenshots of the main screens in the `?demo` preview. A diff
// here means a shared style, token or layout changed somewhere visible; update
// the baselines (README "Tests") only when the change is intended.

/** A category in the settings modal's grouped rail. */
function settingsSection(page: Page, name: string) {
  return page.getByRole('navigation', { name: '设置' }).getByRole('button', { name, exact: true });
}

test('an old backend refuses Claude submissions and keeps the draft', async ({ page, openDemo }) => {
  await openDemo('light', 'claude-region=legacy');
  const composer = page.getByRole('textbox', { name: '消息输入' });
  await composer.fill('保留这条草稿');
  await composer.press('Enter');
  const dialog = page.getByRole('dialog', { name: 'Claude Code 暂不可用' });
  await expect(dialog).toContainText('请将此后端升级');
  await dialog.getByRole('button', { name: '关闭' }).click();
  await expect(composer).toHaveText('保留这条草稿');
});

test('a failed Claude turn restores its draft', async ({ page, openDemo }) => {
  await openDemo('light', 'claude-region=turn');
  const composer = page.getByRole('textbox', { name: '消息输入' });
  await composer.fill('恢复被拒绝的草稿');
  await composer.press('Enter');
  const dialog = page.getByRole('dialog', { name: 'Claude Code 暂不可用' });
  await expect(dialog).toContainText('后端无法确认');
  await dialog.getByRole('button', { name: '关闭' }).click();
  await expect(composer).toHaveText('恢复被拒绝的草稿');
});

test('each Claude quota opening rechecks the region', async ({ page, openDemo }) => {
  await openDemo('light', 'claude-region=quota');
  const quota = page.getByRole('button', { name: /^上下文(?:已使用|用量等待)/ });
  for (let attempt = 0; attempt < 2; attempt++) {
    await quota.click();
    const dialog = page.getByRole('dialog', { name: 'Claude Code 暂不可用' });
    await expect(dialog).toContainText('后端无法确认');
    await dialog.getByRole('button', { name: '关闭' }).click();
  }
});

test('a voice recording joins the draft as text and is not sent', async ({ page, openDemo }) => {
  await openDemo();
  const composer = page.getByRole('textbox', { name: '消息输入' });
  await composer.fill('请');
  await page.getByRole('button', { name: '语音输入' }).click();
  const capture = page.getByRole('region', { name: '语音输入' });
  const stop = capture.getByRole('button', { name: /停止并转写/ });
  await expect(stop).toBeVisible();
  // Let the fake microphone buffer a brief clip before stopping.
  await page.waitForTimeout(300);
  // The clip the backend gets is WAV whatever the browser recorded.
  await stop.click();
  await expect(composer).toHaveText('请把结账页的错误提示改成行内显示');
  await expect(page.getByRole('button', { name: '语音输入' })).toBeEnabled();

  // A discarded recording leaves the draft alone.
  await page.getByRole('button', { name: '语音输入' }).click();
  await capture.getByRole('button', { name: /丢弃录音/ }).click();
  await expect(capture).toHaveCount(0);
  await expect(page.getByRole('button', { name: '语音输入' })).toBeEnabled();
  await expect(composer).toHaveText('请把结账页的错误提示改成行内显示');

  // Escape discards the recording too.
  await page.getByRole('button', { name: '语音输入' }).click();
  await expect(capture).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(capture).toHaveCount(0);
  await expect(composer).toHaveText('请把结账页的错误提示改成行内显示');
});

test('a recording left behind in another conversation still reaches its own draft', async ({ page, openDemo }) => {
  await openDemo();
  const composer = page.getByRole('textbox', { name: '消息输入' });
  await page.getByRole('button', { name: '语音输入' }).click();
  const capture = page.getByRole('region', { name: '语音输入' });
  await expect(capture.getByRole('button', { name: /停止并转写/ })).toBeVisible();
  await page.waitForTimeout(300);
  const conversations = page.getByRole('grid', { name: '对话' });
  await conversations.getByRole('row', { name: '为订单列表加分页' }).click();
  await expect(capture).toHaveCount(0);
  await expect(composer).toHaveText('');
  await conversations.getByRole('row', { name: '重构结账页表单校验' }).click();
  await expect(composer).toHaveText('把结账页的错误提示改成行内显示');
});

test('the voice button follows the speech service setting', async ({ page, openDemo }) => {
  await openDemo('light', 'voice=off');
  const button = page.getByRole('button', { name: '语音输入', exact: true });
  await expect(page.getByRole('textbox', { name: '消息输入' })).toBeVisible();
  await expect(button).toHaveCount(0);

  await page.getByRole('button', { name: '设置', exact: true }).click();
  await settingsSection(page, '语音输入').click();
  const section = page.getByRole('region', { name: '语音输入' });
  await section.getByRole('button', { name: /语音服务/ }).click();
  await page.getByRole('option', { name: 'OpenAI' }).click();
  await expect(section).toContainText('API 密钥');
  await page.getByRole('dialog').getByRole('button', { name: '关闭', exact: true }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);

  // Picked but without an API key: the button leads back to the settings.
  await button.click();
  await page.getByRole('button', { name: '打开设置' }).click();
  await expect(section).toContainText('录音会发送给这个服务转写');
});

test('editable inputs hide placeholder text while focused and restore it on blur', async ({ page, openDemo }) => {
  await openDemo();

  // 1. Chat composer (contentEditable TokenInput using ::before placeholder)
  const composer = page.getByRole('textbox', { name: '消息输入' });
  await expect(composer).toHaveAttribute('aria-placeholder', /.+/);
  const composerBeforeOpacity = () =>
    composer.evaluate((el) => getComputedStyle(el, '::before').opacity);

  await composer.blur();
  await expect.poll(composerBeforeOpacity).toBe('1');

  await composer.focus();
  await expect.poll(composerBeforeOpacity).toBe('0');
  await expect(composer).toHaveAttribute('aria-placeholder', /.+/);

  await composer.blur();
  await expect.poll(composerBeforeOpacity).toBe('1');

  // 2. Sidebar quick search (<input> in dashboard-sidebar)
  await page.getByRole('button', { name: '快速搜索' }).click();
  const quickSearch = page.locator('input[type="search"], input[placeholder]').first();
  await expect(quickSearch).toBeFocused();
  await expect(quickSearch).toHaveAttribute('placeholder', /.+/);
  const placeholderStyle = (locator: typeof quickSearch) =>
    locator.evaluate((el) => {
      const style = getComputedStyle(el, '::placeholder');
      return { opacity: style.opacity, color: style.color };
    });

  await expect.poll(async () => (await placeholderStyle(quickSearch)).opacity).toBe('0');
  await expect(quickSearch).toHaveAttribute('placeholder', /.+/);

  await quickSearch.blur();
  await expect.poll(async () => (await placeholderStyle(quickSearch)).opacity).toBe('1');
  await page.keyboard.press('Escape');

  // 3. Native <textarea> + BoardUI InputBase (create-ticket modal & workspace search)
  await page.getByRole('button', { name: '计划', exact: true }).click();
  await page.getByRole('button', { name: '新建任务', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: '新建任务' });
  const titleField = dialog.locator('textarea').first();
  await expect(titleField).toHaveAttribute('placeholder', /.+/);
  // Title auto-focuses when the modal opens, so its placeholder hides immediately.
  await expect.poll(async () => (await placeholderStyle(titleField)).opacity).toBe('0');

  const descField = dialog.locator('textarea').nth(1);
  await expect(descField).toHaveAttribute('placeholder', /.+/);
  await expect.poll(async () => (await placeholderStyle(descField)).opacity).toBe('1');

  await descField.focus();
  await expect.poll(async () => (await placeholderStyle(descField)).opacity).toBe('0');
  await expect.poll(async () => (await placeholderStyle(titleField)).opacity).toBe('1');

  await dialog.getByRole('button', { name: '工作区', exact: true }).click();
  const workspaceSearch = page.getByRole('searchbox', { name: '搜索工作区…' });
  await expect(workspaceSearch).toBeFocused();
  await expect(workspaceSearch).toHaveAttribute('placeholder', /.+/);
  await expect.poll(async () => (await placeholderStyle(workspaceSearch)).opacity).toBe('0');
  await workspaceSearch.blur();
  await expect.poll(async () => (await placeholderStyle(workspaceSearch)).opacity).toBe('1');
});

const SETTINGS_TABS = {
  功能: 'features',
  外观: 'appearance',
  后端连接: 'backends',
  后端组: 'mesh',
  'CLI 管理': 'cli',
  'SSH 连接': 'ssh',
  通知: 'notifications',
  'Agent 桌面工具': 'agent-desktop',
  'Agent 调用': 'agent-calling',
  'Agent 预设': 'agent-presets',
  智能工作模式: 'smart-work-mode',
  语音输入: 'voice-input',
  关于: 'about',
};

/** Scrolls the Schedule page's calendar to 08:30: `settle` leaves scrolled
 * containers at their end, which is midnight there. */
async function showMorning(page: Page) {
  await page.locator('[data-schedule-hours]').evaluate((element) => { element.scrollTop = 17 * 32; });
}

for (const theme of ['light', 'dark'] as Theme[]) {
  test.describe(`${theme} theme`, () => {
    test('workbench with an open conversation', async ({ page, openDemo }) => {
      await openDemo(theme);
      await expect(page).toHaveScreenshot(`workbench-${theme}.png`, { mask: volatile(page) });
    });

    test('Claude region refusal keeps the submitted draft', async ({ page, openDemo }) => {
      await openDemo(theme, 'claude-region=prompt');
      const composer = page.getByRole('textbox', { name: '消息输入' });
      await composer.fill('保留这条草稿');
      await composer.press('Enter');
      const dialog = page.getByRole('dialog', { name: 'Claude Code 暂不可用' });
      await expect(dialog).toContainText('Anthropic 不支持此后端的连接地区');
      await expect(dialog).toContainText('检测到的地区：XX');
      await expect(dialog).toHaveScreenshot(`claude-region-refused-${theme}.png`);
      await dialog.getByRole('button', { name: '关闭' }).click();
      await expect(composer).toHaveText('保留这条草稿');
    });

    // A finished run is titled by what it did; its steps name the action and
    // the files it touched as chips.
    test('expanded execution group', async ({ page, openDemo }) => {
      await openDemo(theme);
      const header = page.getByRole('button', { name: '编辑 2 个文件 · 运行 1 条命令 · 读取 1 个文件 · 另 1 步' });
      await header.click();
      await expect(page.getByRole('button', { name: /^读取 PaymentForm\.tsx/ })).toBeVisible();
      const group = header.locator('xpath=ancestor::section[1]');
      await settle(page);
      await expect(group).toHaveScreenshot(`execution-group-${theme}.png`);
    });

    // `board=busy`: a conversation waits on a permission prompt, so both live lists have rows.
    test('home page', async ({ page, openDemo }) => {
      await openDemo(theme, 'board=busy', 'home');
      await expect(page.getByRole('region', { name: '等待回复' }).getByText('等待授权')).toBeVisible();
      await expect(page.getByText('5 小时窗口')).toBeVisible();
      await expect(page).toHaveScreenshot(`home-${theme}.png`, { mask: volatile(page) });
    });

    test('home page: customizing the layout', async ({ page, openDemo }) => {
      await openDemo(theme, 'board=busy', 'home');
      await expect(page.getByText('5 小时窗口')).toBeVisible();
      await page.getByRole('button', { name: '自定义布局' }).click();
      await page.getByRole('button', { name: '移除「今日用量」' }).click();
      await page.getByRole('button', { name: '添加卡片' }).click();
      await expect(page.getByRole('option', { name: '今日用量' })).toBeVisible();
      await settle(page);
      await expect(page).toHaveScreenshot(`home-customize-${theme}.png`, { mask: volatile(page) });
    });

    // `tour=1`: the first-run tour, on the home page of a fresh device.
    test('first-run tour', async ({ page, openDemo }) => {
      await openDemo(theme, 'tour=1', 'home');
      const welcome = page.getByRole('dialog', { name: '欢迎使用 TodeX' });
      await expect(welcome).toContainText('1 / 7');
      await expect(page).toHaveScreenshot(`tour-welcome-${theme}.png`, { mask: volatile(page) });
      await welcome.getByRole('button', { name: '开始了解' }).click();
      await expect(page.getByRole('dialog', { name: '先连接后端' })).toContainText('2 / 7');
      await settle(page);
      await expect(page).toHaveScreenshot(`tour-connect-${theme}.png`, { mask: volatile(page) });
    });

    test('right panel', async ({ page, openDemo }) => {
      await openDemo(theme);
      await page.getByRole('button', { name: '打开右侧面板' }).click();
      await settle(page);
      await expect(page).toHaveScreenshot(`right-panel-${theme}.png`, { mask: volatile(page) });
    });

    // The status tab's commit history is a BoardUI Commit Trail: the latest
    // commit first, older ones revealed a page at a time, a commit opens in place.
    test('git status commit trail', async ({ page, openDemo }) => {
      await openDemo(theme);
      await page.getByRole('button', { name: 'GitHub 操作' }).click();
      const dialog = page.getByRole('dialog');
      const trail = dialog.getByRole('list', { name: /提交记录/ });
      await expect(trail.locator(':scope > li')).toHaveCount(1);
      await settle(page);
      await expect(dialog).toHaveScreenshot(`git-commit-trail-${theme}.png`);
      await dialog.getByRole('button', { name: '显示更早的 5 个提交' }).click();
      await expect(trail.locator(':scope > li')).toHaveCount(6);
      await trail.getByRole('button', { name: /split useCheckoutForm/ }).click();
      await settle(page);
      await expect(dialog).toHaveScreenshot(`git-commit-trail-expanded-${theme}.png`);
    });

    // The Git menu's PR, Issue and CI tabs list the repository's GitHub items;
    // the status tab's CI line summarizes the latest commit's runs and opens CI.
    test('git github tabs', async ({ page, openDemo }) => {
      await openDemo(theme);
      await page.getByRole('button', { name: 'GitHub 操作' }).click();
      const dialog = page.getByRole('dialog');
      await dialog.getByRole('button', { name: /查看 CI: 1 个失败/ }).click();
      const panel = dialog.getByRole('tabpanel');
      await expect(panel.getByRole('button', { name: '让 Agent 修复' })).toBeVisible();
      await settle(page);
      await expect(dialog).toHaveScreenshot(`git-ci-${theme}.png`);
      await dialog.getByRole('tab', { name: /^PR/ }).click();
      await expect(panel.getByRole('link', { name: /Cache shipping rates/ })).toBeVisible();
      await settle(page);
      await expect(dialog).toHaveScreenshot(`git-pull-requests-${theme}.png`);
      await dialog.getByRole('tab', { name: /^Issue/ }).click();
      await panel.getByRole('radio', { name: '全部' }).or(panel.getByRole('button', { name: '全部' })).click();
      await expect(panel.getByRole('link', { name: 'Support IE 11' })).toBeVisible();
      await settle(page);
      await expect(dialog).toHaveScreenshot(`git-issues-${theme}.png`);
    });

    // The Git Diff tab shows the working-tree diff in a BoardUI code block:
    // added and removed lines get tinted rows, hunk headers their own color.
    test('git diff tab', async ({ page, openDemo }) => {
      await openDemo(theme);
      await page.getByRole('button', { name: '打开右侧面板' }).click();
      await settle(page);
      await page.getByRole('button', { name: '新建工作台标签' }).click();
      await page.getByRole('menuitem', { name: 'Git Diff' }).click();
      await expect(page.getByText('+++ b/src/checkout/schema.ts')).toBeVisible();
      await page.mouse.move(0, 0);
      await settle(page);
      await expect(page).toHaveScreenshot(`workbench-git-diff-${theme}.png`, { mask: volatile(page) });
    });

    // The Terminal tab fits inside its padded card across viewport heights
    // without clipping the bottom prompt line or overlapping the scrollbar.
    test('terminal tab', async ({ page, openDemo }) => {
      await openDemo(theme);
      await page.getByRole('button', { name: '打开右侧面板' }).click();
      await settle(page);
      await page.getByRole('button', { name: '新建工作台标签' }).click();
      await page.getByRole('menuitem', { name: '终端' }).click();
      await expect(page.locator('.xterm-screen')).toBeVisible();
      await expect(page.getByRole('button', { name: '停止终端' })).toBeEnabled();
      if (theme === 'light') {
        for (let height = 880; height <= 900; height += 2) {
          await page.setViewportSize({ width: 1440, height });
          await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
          const fit = await page.evaluate(() => {
            const app = document.querySelector<HTMLElement>('[role="application"]');
            const screen = app?.querySelector<HTMLElement>('.xterm-screen');
            const card = app?.parentElement?.parentElement?.parentElement;
            if (!app || !screen || !card) return null;
            const appRect = app.getBoundingClientRect();
            const screenRect = screen.getBoundingClientRect();
            const cardRect = card.getBoundingClientRect();
            return {
              bottomOverflow: screenRect.bottom - appRect.bottom,
              rightOverflow: screenRect.right - appRect.right,
              bottomPadding: cardRect.bottom - appRect.bottom,
            };
          });
          expect(fit).not.toBeNull();
          expect(fit!.bottomOverflow, `height=${height}`).toBeLessThanOrEqual(0.5);
          expect(fit!.rightOverflow, `height=${height}`).toBeLessThanOrEqual(0.5);
          expect(fit!.bottomPadding, `height=${height}`).toBeGreaterThanOrEqual(7.5);
        }
        await page.setViewportSize({ width: 1440, height: 900 });
      }
      await page.evaluate(() => {
        if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
      });
      await page.mouse.move(0, 0);
      await settle(page);
      // The toolbar carries the live measured backend latency chip, whose width
      // shifts with its digits just like the sidebar identity card.
      const latencyRow = page.getByRole('textbox', { name: '终端路径' }).locator('xpath=ancestor::div[contains(@class,"mb-3")][1]');
      await expect(page).toHaveScreenshot(`workbench-terminal-${theme}.png`, { mask: [...volatile(page), latencyRow] });
    });

    // The + menu offers a chat; picking it opens a new conversation beside
    // the main one that follows the main conversation live.
    test('side chat', async ({ page, openDemo }) => {
      await openDemo(theme);
      await page.getByRole('button', { name: '打开右侧面板' }).click();
      await settle(page);
      await page.getByRole('button', { name: '新建工作台标签' }).click();
      await expect(page.getByRole('menuitem', { name: '对话' })).toBeVisible();
      await settle(page);
      await expect(page).toHaveScreenshot(`workbench-new-tab-menu-${theme}.png`, { mask: volatile(page) });
      await page.getByRole('menuitem', { name: '对话' }).click();
      await expect(page.getByRole('textbox', { name: '消息输入' })).toHaveCount(2);
      await expect(page.getByRole('button', { name: '实时引用：重构结账页表单校验' })).toBeVisible();
      await page.mouse.move(0, 0);
      await settle(page);
      await expect(page).toHaveScreenshot(`side-chat-new-${theme}.png`, { mask: volatile(page) });
    });

    test('model and reasoning card', async ({ page, openDemo }) => {
      await openDemo(theme);
      await page.getByRole('button', { name: '选择模型和思考强度' }).click();
      await settle(page);
      await expect(page).toHaveScreenshot(`model-card-${theme}.png`, { mask: volatile(page) });
    });

    test('山海经 model table on a long press', async ({ page, openDemo }) => {
      // The table deals models with Math.random; a seeded generator keeps the deal stable.
      await page.addInitScript(() => {
        let state = 20261020;
        Math.random = () => {
          state = (state + 0x6d2b79f5) | 0;
          let value = Math.imul(state ^ (state >>> 15), 1 | state);
          value = (value + Math.imul(value ^ (value >>> 7), 61 | value)) ^ value;
          return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
        };
      });
      await openDemo(theme);
      await page.getByRole('button', { name: '选择模型和思考强度' }).click();
      const trigger = page.getByRole('button', { name: '选择模型', exact: true });
      const box = await trigger.boundingBox();
      if (!box) throw new Error('model picker trigger is not visible');
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      await page.mouse.down();
      const table = page.getByRole('dialog', { name: '山海经模型周期表' });
      await expect(table).toBeVisible();
      await page.mouse.up();
      await expect(page.getByRole('dialog', { name: '选择模型' })).toHaveCount(0);
      await page.mouse.move(0, 0);
      await settle(page);
      await expect(page).toHaveScreenshot(`model-shanhai-${theme}.png`, { mask: volatile(page) });
    });

    test('quick search', async ({ page, openDemo }) => {
      await openDemo(theme);
      await page.getByRole('button', { name: '快速搜索' }).click();
      await page.keyboard.type('结账');
      await settle(page);
      await expect(page).toHaveScreenshot(`quick-search-${theme}.png`, { mask: volatile(page) });
    });

    test('new empty conversation', async ({ page, openDemo }) => {
      await openDemo(theme);
      await page.getByRole('button', { name: '新建对话' }).click();
      await settle(page);
      await expect(page).toHaveScreenshot(`new-conversation-${theme}.png`, { mask: volatile(page) });
    });

    test('task board', async ({ page, openDemo }) => {
      await openDemo(theme);
      await page.getByRole('button', { name: '计划', exact: true }).click();
      await settle(page);
      await expect(page).toHaveScreenshot(`task-board-${theme}.png`, { mask: volatile(page) });
    });

    test('plan calendar', async ({ page, openDemo }) => {
      await openDemo(theme);
      await page.getByRole('button', { name: '计划', exact: true }).click();
      await page.getByRole('radio', { name: '日历' }).click();
      await expect(page.getByText('还有 2 项')).toBeVisible();
      await settle(page);
      await expect(page).toHaveScreenshot(`plan-calendar-${theme}.png`, { mask: volatile(page) });
    });

    // A task's dates: the BoardUI two-month range picker, opened from the
    // detail sheet's date pill on a task with a start and a due date.
    test('plan task date range', async ({ page, openDemo }) => {
      await openDemo(theme);
      await page.getByRole('button', { name: '计划', exact: true }).click();
      await page.getByText('首页首屏性能优化', { exact: true }).first().click();
      await page.getByRole('button', { name: '日期', exact: true }).click();
      await expect(page.getByRole('dialog', { name: '日期' })).toBeVisible();
      await expect(page.getByText('共 5 天')).toBeVisible();
      await settle(page);
      await expect(page).toHaveScreenshot(`plan-date-range-${theme}.png`, { mask: volatile(page) });
    });

    // Create task modal's workspace picker with search box: filtering, empty
    // state, and picking a matching workspace.
    test('plan create task workspace search', async ({ page, openDemo }) => {
      await openDemo(theme);
      await page.getByRole('button', { name: '计划', exact: true }).click();
      await page.getByRole('button', { name: '新建任务', exact: true }).click();
      const dialog = page.getByRole('dialog', { name: '新建任务' });
      await expect(dialog).toBeVisible();
      await dialog.getByRole('button', { name: '工作区', exact: true }).click();
      const search = page.getByRole('searchbox', { name: '搜索工作区…' });
      await expect(search).toBeFocused();
      await search.fill('design');
      const menu = page.getByRole('menu', { name: '工作区' });
      await expect(menu.getByRole('menuitemradio', { name: 'design-tokens' })).toBeVisible();
      await expect(menu.getByRole('menuitemradio', { name: 'lumen-web' })).toHaveCount(0);
      await settle(page);
      await expect(page).toHaveScreenshot(`plan-create-workspace-search-${theme}.png`, { mask: volatile(page) });
      await search.fill('no-such-workspace');
      await expect(menu.getByText('未找到匹配的工作区')).toBeVisible();
      await search.press('Escape');
      await expect(search).toHaveValue('');
      await search.press('Escape');
      await expect(menu).toBeHidden();
      await expect(dialog).toBeVisible();
      await dialog.getByRole('button', { name: '工作区', exact: true }).click();
      const reopenedSearch = page.getByRole('searchbox', { name: '搜索工作区…' });
      await expect(reopenedSearch).toBeFocused();
      await expect(reopenedSearch).toHaveValue('');
      await reopenedSearch.fill('infra');
      await menu.getByRole('menuitemradio', { name: 'infra-scripts' }).click();
      await expect(menu).toBeHidden();
      await expect(dialog).toBeVisible();
      await expect(dialog.getByRole('button', { name: '工作区', exact: true })).toContainText('infra-scripts');
    });

    // The Schedule page: the Plan's waiting tasks beside the calendar of the
    // next seven days, the legacy task schedule on it, and the list of
    // scheduled sends under it.
    test('schedule page', async ({ page, openDemo }) => {
      await openDemo(theme);
      await page.getByRole('button', { name: '安排', exact: true }).click();
      await expect(page.getByText('待安排 4 项', { exact: false })).toBeVisible();
      await settle(page);
      await showMorning(page);
      await expect(page).toHaveScreenshot(`schedule-page-${theme}.png`, { mask: volatile(page) });
    });

    // A task dropped off the grid lands on the nearest half hour (the preview
    // names it), and a second one at the same time sits beside it.
    test('schedule page: tasks dropped at the same time', async ({ page, openDemo }) => {
      await openDemo(theme);
      await page.getByRole('button', { name: '安排', exact: true }).click();
      await showMorning(page);
      const drag = async () => {
        const from = await page.locator('[data-schedule-item^="task:"]').first().boundingBox();
        const day = await page.locator('[data-schedule-day="1"]').boundingBox();
        if (!from || !day) throw new Error('schedule board not laid out');
        await page.mouse.move(from.x + 20, from.y + 10);
        await page.mouse.down();
        // 32px a half hour; the pointer holds the task 16px below its start,
        // so this is 10:37.
        await page.mouse.move(day.x + 30, day.y + 21 * 32 + 8 + 16, { steps: 8 });
        await expect(page.locator(`[data-schedule-target="${1440 + 630}"]`)).toHaveText('周三 21 10:30');
      };
      const close = () => page.getByLabel('通知', { exact: true }).getByRole('button', { name: '关闭通知' }).click();
      const cards = page.locator('[data-schedule-day="1"] [data-schedule-item^="conv:"]');
      await drag();
      await page.mouse.up();
      await close();
      await expect(cards).toHaveCount(1);
      await drag();
      await settle(page);
      await showMorning(page);
      await expect(page).toHaveScreenshot(`schedule-dragging-${theme}.png`, { mask: volatile(page) });
      await page.mouse.up();
      await close();
      await expect(cards).toHaveCount(2);
      await expect(page.getByText('10月21日 10:30')).toHaveCount(2);
      await page.mouse.move(0, 0);
      await settle(page);
      await showMorning(page);
      await expect(page).toHaveScreenshot(`schedule-dropped-${theme}.png`, { mask: volatile(page) });
    });

    // Auto places the whole stack as a draft that only Apply schedules.
    test('schedule page: auto draft', async ({ page, openDemo }) => {
      await openDemo(theme);
      await page.getByRole('button', { name: '安排', exact: true }).click();
      await page.getByRole('radio', { name: '自动' }).click();
      await expect(page.getByText('已自动排入 4 项', { exact: false })).toBeVisible();
      await page.mouse.move(0, 0);
      await settle(page);
      await showMorning(page);
      await expect(page).toHaveScreenshot(`schedule-auto-draft-${theme}.png`, { mask: volatile(page) });
    });

    test('schedule page: edit waiting task details', async ({ page, openDemo }) => {
      await openDemo(theme);
      await page.getByRole('button', { name: '安排', exact: true }).click();
      const firstWaiting = page.locator('[data-schedule-item^="task:"]').first();
      await firstWaiting.click();
      const dialog = page.getByRole('dialog', { name: '夜间备份告警接入飞书' });
      await expect(dialog).toBeVisible();
      const promptBox = dialog.getByRole('textbox', { name: '提示词' });
      await expect(promptBox).toHaveValue('任务：夜间备份告警接入飞书\n截止日期：2026-10-19');
      await dialog.getByRole('button', { name: /Agent/ }).click();
      await page.getByRole('option', { name: 'Codex CLI' }).click();
      await promptBox.fill('巡检夜间备份日志并发送飞书告警');
      await page.mouse.move(0, 0);
      await settle(page);
      await expect(page).toHaveScreenshot(`schedule-detail-waiting-${theme}.png`, { mask: volatile(page) });
      await dialog.getByRole('button', { name: '保存', exact: true }).click();
      await expect(dialog).toBeHidden();
      await expect(firstWaiting).toContainText('Codex CLI');
    });

    test('schedule page: edit scheduled conversation details', async ({ page, openDemo }) => {
      await openDemo(theme);
      await page.getByRole('button', { name: '安排', exact: true }).click();
      await showMorning(page);
      const from = await page.locator('[data-schedule-item^="task:"]').first().boundingBox();
      const day = await page.locator('[data-schedule-day="1"]').boundingBox();
      if (!from || !day) throw new Error('schedule board not laid out');
      await page.mouse.move(from.x + 20, from.y + 10);
      await page.mouse.down();
      await page.mouse.move(day.x + 30, day.y + 21 * 32 + 8 + 16, { steps: 8 });
      await page.mouse.up();
      await page.getByLabel('通知', { exact: true }).getByRole('button', { name: '关闭通知' }).click();
      const scheduledCard = page.locator('[data-schedule-day="1"] [data-schedule-item^="conv:"]').first();
      await expect(scheduledCard).toBeVisible();
      await scheduledCard.click();
      const dialog = page.getByRole('dialog', { name: '夜间备份告警接入飞书' });
      await expect(dialog).toBeVisible();
      const promptBox = dialog.getByRole('textbox', { name: '提示词' });
      await expect(promptBox).toHaveValue('任务：夜间备份告警接入飞书\n截止日期：2026-10-19');
      await page.mouse.move(0, 0);
      await settle(page);
      await expect(page).toHaveScreenshot(`schedule-detail-scheduled-${theme}.png`, { mask: volatile(page) });
      await promptBox.fill('更新后的夜间备份告警指令');
      await dialog.getByRole('button', { name: '保存', exact: true }).click();
      await expect(dialog).toBeHidden();
      await scheduledCard.click();
      await expect(page.getByRole('dialog', { name: '夜间备份告警接入飞书' }).getByRole('textbox', { name: '提示词' }))
        .toHaveValue('更新后的夜间备份告警指令');
    });

    test('plan start conversation allows agent switching', async ({ page, openDemo }) => {
      await openDemo(theme);
      await page.getByRole('button', { name: '计划', exact: true }).click();
      await page.getByRole('button', { name: '开始对话' }).first().click();
      await expect(page.getByRole('textbox', { name: '消息输入' })).toContainText('任务：');
      const agentButton = page.getByRole('button', { name: /选择 Agent/ });
      await expect(agentButton).toBeEnabled();
      await agentButton.click();
      await page.getByRole('option', { name: 'Codex CLI' }).click();
      await expect(agentButton).toContainText('Codex CLI');
    });

    test('profile page', async ({ page, openDemo }) => {
      await openDemo(theme);
      await page.getByRole('button', { name: '个人主页' }).click();
      await settle(page);
      await expect(page).toHaveScreenshot(`profile-${theme}.png`, { mask: volatile(page) });
    });

    test('profile charts', async ({ page, openDemo }) => {
      await openDemo(theme);
      await page.getByRole('button', { name: '个人主页' }).click();
      await page.getByText('活跃时段').scrollIntoViewIfNeeded();
      await settle(page);
      await expect(page).toHaveScreenshot(`profile-charts-${theme}.png`, { mask: volatile(page) });
    });

    test('profile model usage', async ({ page, openDemo }) => {
      await openDemo(theme);
      await page.getByRole('button', { name: '个人主页' }).click();
      await page.getByRole('region', { name: /^Model usage/ }).scrollIntoViewIfNeeded();
      await settle(page);
      await expect(page).toHaveScreenshot(`profile-model-usage-${theme}.png`, { mask: volatile(page) });
    });

    test('voice recording in the composer', async ({ page, openDemo }) => {
      await openDemo(theme);
      await page.getByRole('button', { name: '语音输入' }).click();
      await expect(page.getByRole('region', { name: '语音输入' })).toBeVisible();
      await page.mouse.move(0, 0);
      await settle(page);
      await expect(page).toHaveScreenshot(`voice-recording-${theme}.png`, { mask: volatile(page) });
    });

    test('agent goal above the composer', async ({ page, openDemo }) => {
      await openDemo(theme);
      await page.getByText('design-tokens', { exact: true }).click();
      await page.getByText('同步 HeroUI 主题变量').first().click();
      await expect(page.getByText(/^目标 · /)).toBeVisible();
      await settle(page);
      await expect(page).toHaveScreenshot(`goal-${theme}.png`, { mask: volatile(page) });
    });

    // The running Codex turn's plan: a collapsible checklist above the composer.
    test('agent plan steps above the composer', async ({ page, openDemo }) => {
      await openDemo(theme);
      await page.getByText('排查 Safari 下商品卡片抖动').first().click();
      const steps = page.getByRole('list', { name: '计划步骤' });
      await expect(steps.getByRole('listitem')).toHaveCount(3);
      await expect(page.getByText('先确认抖动来源，再用 WebKit 测试复现并修复。')).toBeVisible();
      const header = page.getByRole('button', { name: '计划 1/3', exact: true });
      await expect(header).toHaveAttribute('aria-expanded', 'true');
      const elapsed = page.getByText(/^\d+m \d{2}s$/);
      await settle(page);
      await expect(page).toHaveScreenshot(`plan-steps-${theme}.png`, { mask: [...volatile(page), elapsed] });
      await header.click();
      await expect(header).toHaveAttribute('aria-expanded', 'false');
      await expect(steps).toBeHidden();
    });

    // Codex's own config warning stays a quiet line; auto-review outcomes and
    // guardian safety warnings fold into the working process so per-action
    // reviews do not split tool runs.
    test('Codex warning and auto-review notices', async ({ page, openDemo }) => {
      await openDemo(theme);
      await page.getByText('排查 Safari 下商品卡片抖动').first().click();
      await expect(page.getByRole('note').filter({ hasText: 'Codex CLI 配置警告' })).toBeVisible();
      await expect(page.getByRole('note').filter({ hasText: 'Codex CLI 自动审查已批准' })).toHaveCount(0);
      await expect(page.getByRole('note').filter({ hasText: 'Codex CLI 安全警告' })).toHaveCount(0);
      // The conversation is still running: its folded steps show the running
      // tool's elapsed time, which ticks while the test runs.
      const elapsed = page.getByText(/^\d+m \d{2}s$/);
      await expect(elapsed).toBeVisible();
      const processToggle = page.locator('main section > button[aria-expanded="false"]').first();
      await processToggle.click();
      await expect(page.getByText('Codex CLI 自动审查已批准')).toBeVisible();
      await expect(page.getByText('Codex CLI 安全警告')).toBeVisible();
      await expect(page.getByText('pnpm exec playwright test --project=webkit catalog').first()).toBeVisible();
      await settle(page);
      await expect(page).toHaveScreenshot(`codex-notices-${theme}.png`, { mask: [...volatile(page), elapsed] });
    });

    test('waiting on background tasks after the turn', async ({ page, openDemo }) => {
      await openDemo(theme);
      await page.getByText('lumen-api', { exact: true }).click();
      await page.getByText('支付回调幂等处理').first().click();
      await expect(page.getByText('等待后台任务（1 个）')).toBeVisible();
      // Only the background tasks keep it working, so they can be stopped.
      await expect(page.getByRole('button', { name: '停止后台任务' })).toBeVisible();
      // The sidebar keeps the conversation marked as working as well.
      await expect(page.getByRole('row', { name: /支付回调幂等处理/ }).getByLabel('正在工作')).toBeVisible();
      // So does the Lumen group folder holding that workspace.
      await expect(page.getByRole('row', { name: 'Lumen', exact: true }).getByLabel('正在工作')).toBeVisible();
      // The composer stays lit while the agent waits; its light fades in.
      await expect.poll(() => page.locator('.bui-composer-loader-rect').first()
        .evaluate(rect => getComputedStyle(rect.closest('svg')!.parentElement!).opacity)).toBe('1');
      await settle(page);
      await expect(page).toHaveScreenshot(`background-tasks-${theme}.png`, { mask: volatile(page) });
    });

    // Files dragged anywhere over the conversation: the drop overlay, then
    // the uploaded file's capsule in the composer.
    test('dropping a file onto the conversation', async ({ page, openDemo }) => {
      await openDemo(theme);
      const composer = page.getByRole('textbox', { name: '消息输入' });
      await expect(composer).toBeVisible();
      const dataTransfer = await page.evaluateHandle(() => {
        const transfer = new DataTransfer();
        transfer.items.add(new File(['# 设计说明\n'], '设计说明.md', { type: 'text/markdown' }));
        return transfer;
      });
      await composer.dispatchEvent('dragenter', { dataTransfer });
      await composer.dispatchEvent('dragover', { dataTransfer });
      await expect(page.getByText('拖到这里添加附件')).toBeVisible();
      await settle(page);
      await expect(page).toHaveScreenshot(`attachment-drop-${theme}.png`, { mask: volatile(page) });
      await composer.dispatchEvent('drop', { dataTransfer });
      const capsule = composer.locator('.composer-ref').filter({ hasText: '设计说明.md' });
      await expect(capsule).toBeVisible();
      await expect(capsule.locator('[aria-busy]')).toHaveCount(0);
      await settle(page);
      await expect(page).toHaveScreenshot(`attachment-capsule-${theme}.png`, { mask: volatile(page) });
    });

    // Pasted multi-line text becomes a capsule; its preview can expand it
    // back into the composer as plain text.
    test('expanding a pasted text capsule', async ({ page, openDemo }) => {
      await openDemo(theme);
      const composer = page.getByRole('textbox', { name: '消息输入' });
      await expect(composer).toBeVisible();
      const pasted = '第一行：检查回调签名\n第二行：重试三次后告警';
      await composer.evaluate((element, text) => {
        const data = new DataTransfer();
        data.setData('text/plain', text);
        element.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
      }, pasted);
      const capsule = composer.locator('.composer-ref');
      await expect(capsule).toHaveCount(1);
      await capsule.click();
      const dialog = page.getByRole('dialog');
      await expect(dialog.getByRole('button', { name: '展开到输入框' })).toBeVisible();
      await settle(page);
      await expect(page).toHaveScreenshot(`pasted-text-preview-${theme}.png`, { mask: volatile(page) });
      await dialog.getByRole('button', { name: '展开到输入框' }).click();
      await expect(dialog).toBeHidden();
      await expect(composer.locator('.composer-ref')).toHaveCount(0);
      await expect(composer).toContainText('第二行：重试三次后告警');
    });

    // Images larger than the inline limit (2.5 MB) still render a local
    // preview in the composer modal and a thumbnail once sent.
    test('large image attachment preview', async ({ page, openDemo }) => {
      await openDemo(theme);
      const composer = page.getByRole('textbox', { name: '消息输入' });
      await expect(composer).toBeVisible();
      await composer.evaluate(async (element) => {
        const canvas = document.createElement('canvas');
        canvas.width = 320;
        canvas.height = 200;
        const ctx = canvas.getContext('2d')!;
        const gradient = ctx.createLinearGradient(0, 0, 320, 200);
        gradient.addColorStop(0, '#1d4ed8');
        gradient.addColorStop(1, '#0f766e');
        ctx.fillStyle = gradient;
        ctx.fillRect(0, 0, 320, 200);
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(28, 28, 120, 72);
        ctx.fillStyle = '#f59e0b';
        ctx.beginPath();
        ctx.arc(230, 120, 44, 0, Math.PI * 2);
        ctx.fill();
        const blob = await new Promise<Blob>((resolve) => canvas.toBlob((out) => resolve(out!), 'image/png'));
        const base = new Uint8Array(await blob.arrayBuffer());
        // Insert a valid ancillary tEXt chunk before IEND (last 12 bytes) so
        // the PNG is > 2.5 MB while decoding instantaneously.
        const payload = new Uint8Array(2_700_000);
        payload.set([0x6e, 0x6f, 0x74, 0x65, 0x00]); // "note\0"
        payload.fill(0x61, 5);
        const type = new Uint8Array([0x74, 0x45, 0x58, 0x74]); // "tEXt"
        const crcTable = new Uint32Array(256);
        for (let n = 0; n < 256; n += 1) {
          let c = n;
          for (let k = 0; k < 8; k += 1) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
          crcTable[n] = c >>> 0;
        }
        let crc = 0xffffffff;
        for (const byte of type) crc = crcTable[(crc ^ byte) & 0xff] ^ (crc >>> 8);
        for (const byte of payload) crc = crcTable[(crc ^ byte) & 0xff] ^ (crc >>> 8);
        crc = (crc ^ 0xffffffff) >>> 0;
        const chunk = new Uint8Array(12 + payload.length);
        const view = new DataView(chunk.buffer);
        view.setUint32(0, payload.length);
        chunk.set(type, 4);
        chunk.set(payload, 8);
        view.setUint32(8 + payload.length, crc);
        const oversized = new Uint8Array(base.length + chunk.length);
        oversized.set(base.subarray(0, base.length - 12), 0);
        oversized.set(chunk, base.length - 12);
        oversized.set(base.subarray(base.length - 12), base.length - 12 + chunk.length);
        const file = new File([oversized], 'large-diagram.png', { type: 'image/png' });
        const data = new DataTransfer();
        data.items.add(file);
        element.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
      });
      const capsule = composer.locator('.composer-ref');
      await expect(capsule).toHaveCount(1);
      await capsule.click();
      const dialog = page.getByRole('dialog');
      await expect(dialog.getByText('/tmp/todex/file/demo-upload-1/large-diagram.png')).toBeVisible();
      await expect(dialog.getByText('没有可预览的内容')).toHaveCount(0);
      const previewImg = dialog.locator('img');
      await expect(previewImg).toBeVisible();
      await expect.poll(() => previewImg.evaluate((el: HTMLImageElement) => el.complete && el.naturalWidth > 0)).toBe(true);
      await settle(page);
      await expect(page).toHaveScreenshot(`large-image-preview-${theme}.png`, { mask: volatile(page) });
      await dialog.getByRole('button', { name: '关闭' }).last().click();
      await expect(dialog).toBeHidden();
      await page.getByRole('button', { name: /^发送/ }).click();
      const sentList = page.getByRole('list', { name: '已发送的附件' });
      const sentTileImg = sentList.locator('img');
      await expect(sentTileImg).toBeVisible();
      await expect.poll(() => sentTileImg.evaluate((el: HTMLImageElement) => el.complete && el.naturalWidth > 0)).toBe(true);
      await sentList.getByRole('button', { name: 'large-diagram.png' }).click();
      const sentDialog = page.getByRole('dialog');
      await expect(sentDialog.getByText('没有可预览的内容')).toHaveCount(0);
      const sentPreviewImg = sentDialog.locator('img');
      await expect(sentPreviewImg).toBeVisible();
      await expect.poll(() => sentPreviewImg.evaluate((el: HTMLImageElement) => el.complete && el.naturalWidth > 0)).toBe(true);
    });

    test('private conversation', async ({ page, openDemo }) => {
      await openDemo(theme);
      await page.getByText('infra-scripts', { exact: true }).click();
      await page.getByText('轮换部署密钥').first().click();
      await expect(page.getByText(/^隐私对话：内容只保存在守护进程内存中/)).toBeVisible();
      await expect(page.getByRole('img', { name: '隐私对话' })).toBeVisible();
      await settle(page);
      await expect(page).toHaveScreenshot(`private-conversation-${theme}.png`, { mask: volatile(page) });
    });

    test('unified sidebar', async ({ page, openDemo }) => {
      await openDemo(theme);
      await page.getByRole('button', { name: '设置', exact: true }).click();
      await settingsSection(page, '外观').click();
      await page.getByRole('radio', { name: '统一' }).click();
      await page.getByRole('button', { name: '关闭', exact: true }).click();
      // The active workspace opens by itself; a second one opens on click.
      await page.getByRole('row', { name: 'lumen-api' }).click();
      await expect(page.getByRole('row', { name: '支付回调幂等处理' })).toBeVisible();
      await expect(page.getByRole('grid', { name: '对话' })).toHaveCount(0);
      await page.mouse.move(900, 300);
      await settle(page);
      await expect(page).toHaveScreenshot(`unified-sidebar-${theme}.png`, { mask: volatile(page) });
    });

    // Settings > Appearance > Icon style redraws every icon in the app: the
    // original Remix set (the default) or HugeIcons' line, solid and duotone
    // styles. Sidebar nav and workspace glyphs stay tinted in all four. Agent
    // marks' motion is infinite, so screenshots show its resting frame.
    test('icon styles', async ({ page, openDemo }) => {
      await openDemo(theme);
      const openAppearance = async () => {
        await page.getByRole('button', { name: '设置', exact: true }).click();
        await settingsSection(page, '外观').click();
      };
      await openAppearance();
      await expect(page.getByRole('radio', { name: 'Remix', exact: true })).toBeChecked();
      await expect(page.getByRole('radio', { name: '动态' })).toBeChecked();
      await settle(page);
      await expect(page).toHaveScreenshot(`icon-style-settings-${theme}.png`, { mask: volatile(page) });
      for (const [label, style] of [['线条', 'stroke'], ['实心', 'solid'], ['双色', 'bulk']] as const) {
        await page.getByRole('radio', { name: label, exact: true }).click();
        await page.getByRole('button', { name: '关闭', exact: true }).click();
        await page.mouse.move(900, 300);
        await settle(page);
        await expect(page).toHaveScreenshot(`icon-style-${style}-${theme}.png`, { mask: volatile(page) });
        await openAppearance();
      }
    });

    // Settings > Appearance > Accent color re-tints every interactive surface
    // (primary buttons, switches, selections, focus rings) through BoardUI's
    // accent ramp; chart and status colors keep their hues.
    test('accent color', async ({ page, openDemo }) => {
      await openDemo(theme);
      await page.getByRole('button', { name: '设置', exact: true }).click();
      await settingsSection(page, '外观').click();
      await expect(page.getByRole('button', { name: '蓝色' })).toHaveAttribute('aria-pressed', 'true');
      await page.getByRole('button', { name: '紫罗兰' }).click();
      await expect(page.getByRole('button', { name: '紫罗兰' })).toHaveAttribute('aria-pressed', 'true');
      await page.mouse.move(900, 300);
      await settle(page);
      await expect(page).toHaveScreenshot(`accent-color-settings-${theme}.png`, { mask: volatile(page) });
    });

    // The send button's wheel (right-click or hold) sets how the message goes:
    // at a time, or as a private conversation.
    test('send button wheel', async ({ page, openDemo }) => {
      await openDemo(theme);
      await page.getByRole('textbox', { name: '消息输入' }).fill('明早跑一遍回归测试');
      await page.getByRole('button', { name: /^发送/ }).click({ button: 'right' });
      const wheel = page.getByRole('menu', { name: '发送方式' });
      await expect(wheel.getByRole('menuitem', { name: '定时发送' })).toBeFocused();
      await expect(wheel.getByRole('menuitem', { name: '隐私对话' })).toBeVisible();
      await expect(page.getByRole('tooltip')).toHaveCount(0);
      await settle(page);
      await expect(page).toHaveScreenshot(`send-wheel-${theme}.png`, { mask: volatile(page) });
      await wheel.getByRole('menuitem', { name: '定时发送' }).click();
      const dialog = page.getByRole('dialog', { name: '定时发送' });
      await expect(dialog.getByText(/^按后端时区/)).toBeVisible();
      await expect(dialog).toHaveScreenshot(`schedule-send-dialog-${theme}.png`);
    });

    // Picking a time only sets it (the chip beside send); sending applies it:
    // a draft is created on the backend and the message waits there.
    test('a draft scheduled from the composer', async ({ page, openDemo }) => {
      await openDemo(theme);
      await page.getByRole('button', { name: '新建对话' }).click();
      const composer = page.getByRole('textbox', { name: '消息输入' });
      await composer.fill('明早跑一遍回归测试');
      const send = page.getByRole('button', { name: /^发送/ });
      await send.click({ button: 'right' });
      await page.getByRole('menuitem', { name: '定时发送' }).click();
      const dialog = page.getByRole('dialog', { name: '定时发送' });
      await expect(dialog.getByText(/^按后端时区/)).toBeVisible();
      await dialog.getByRole('button', { name: '定时', exact: true }).click();
      await expect(dialog).toBeHidden();
      await expect(page.getByRole('button', { name: '将于 10月20日 11:00 发送 · 点击取消' })).toHaveText('11:00');
      await expect(composer).toHaveText('明早跑一遍回归测试');
      await page.mouse.move(0, 0);
      await settle(page);
      await expect(page).toHaveScreenshot(`send-mode-scheduled-${theme}.png`, { mask: volatile(page) });
      await send.click();
      await expect(page.getByText(/^定时对话 · 将于/)).toBeVisible();
      const countdown = page.getByText(/已暂存 1 条$/);
      await expect(countdown).toBeVisible();
      await expect(composer).toHaveText('');
      await expect(page.getByRole('button', { name: /点击取消$/ })).toHaveCount(0);
      await page.mouse.move(0, 0);
      await settle(page);
      // The countdown ticks with the flowing clock.
      await expect(page).toHaveScreenshot(`scheduled-draft-${theme}.png`, { mask: [...volatile(page), countdown] });
    });

    test('settings: general', async ({ page, openDemo }) => {
      await openDemo(theme);
      await page.getByRole('button', { name: '设置', exact: true }).click();
      await expect(settingsSection(page, '通用')).toBeVisible();
      await settle(page);
      await expect(page).toHaveScreenshot(`settings-general-${theme}.png`, { mask: volatile(page) });
    });
  });
}

// The remaining settings tabs once, in the light theme: the dark theme rides
// the same tokens, which the screens above already cover.
for (const [tab, slug] of Object.entries(SETTINGS_TABS)) {
  test(`settings: ${tab}`, async ({ page, openDemo }) => {
    await openDemo('light');
    await page.getByRole('button', { name: '设置', exact: true }).click();
    await settingsSection(page, tab).click();
    if (slug === 'about') {
      const dialog = page.getByRole('dialog');
      await expect(dialog).toContainText('构建日期');
      await expect(dialog).toContainText('2026-10-20');
      await expect(dialog).toContainText('构建分支');
      await expect(dialog).toContainText('main');
      await expect(dialog).toContainText('构建提交');
      await expect(dialog).toContainText('a1b2c3d');
    }
    await settle(page);
    await expect(page).toHaveScreenshot(`settings-${slug}-light.png`, { mask: volatile(page) });
  });
}

for (const theme of ['light', 'dark'] as Theme[]) {
  test(`smart work mode settings for Pi (${theme})`, async ({ page, openDemo }) => {
    await openDemo(theme);
    await page.getByRole('button', { name: '设置', exact: true }).click();
    await settingsSection(page, '智能工作模式').click();
    await page.getByRole('radio', { name: 'Pi', exact: true }).click();
    await expect(page.getByText('Pi 没有审批机制，执行阶段以完全访问运行')).toBeVisible();
    await settle(page);
    await expect(page).toHaveScreenshot(`settings-smart-work-mode-pi-${theme}.png`, { mask: volatile(page) });
  });
}

test('web access: settings', async ({ page, openDemo }) => {
  await openDemo('light', 'webAccess=1');
  await page.getByRole('button', { name: '设置', exact: true }).click();
  await settingsSection(page, '网页访问').click();
  await settle(page);
  await expect(page).toHaveScreenshot('settings-web-access-light.png', { mask: volatile(page) });
  await page.getByRole('switch', { name: 'SSH 管理' }).evaluate((element) => element.scrollIntoView({ block: 'center' }));
  await expect(page).toHaveScreenshot('settings-web-access-grants-light.png', { mask: volatile(page) });
});

for (const theme of ['light', 'dark'] as Theme[]) {
  test(`kindle panel: settings (${theme})`, async ({ page, openDemo }) => {
    await openDemo(theme, 'kindlePanel=1');
    await page.getByRole('button', { name: '设置', exact: true }).click();
    await settingsSection(page, 'Kindle 面板').click();
    await settle(page);
    await expect(page).toHaveScreenshot(`settings-kindle-panel-${theme}.png`, { mask: volatile(page) });
  });
}

for (const theme of ['light', 'dark'] as Theme[]) {
  // `openDemo` waits for the home page, which the open question covers.
  const open = async (page: Page, state: string) => {
    await page.clock.install({ time: FIXED_NOW });
    await page.emulateMedia({ colorScheme: theme, reducedMotion: 'reduce' });
    await page.goto(`/?demo&theme=${theme}&webAccess=${state}`);
  };

  test(`web access: a new browser asks on the desktop (${theme})`, async ({ page }) => {
    await open(page, 'request');
    const dialog = page.getByRole('dialog');
    await expect(dialog).toContainText('482 913');
    await settle(page);
    await expect(dialog).toHaveScreenshot(`web-access-request-${theme}.png`);
    await dialog.getByRole('button', { name: '允许', exact: true }).click();
    await expect(dialog).toBeHidden();
  });

  // The page a browser gets before it is signed in; the app is not loaded yet.
  test(`web access: signing in from a browser (${theme})`, async ({ page }) => {
    await open(page, 'login');
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
    const requestButton = page.getByRole('button', { name: '请求授权' });
    await expect(requestButton).toBeVisible();
    await settle(page);
    await expect(page).toHaveScreenshot(`web-access-login-${theme}.png`);
    await requestButton.click();
    await expect(page.getByText('482 913')).toBeVisible();
    await settle(page);
    await expect(page).toHaveScreenshot(`web-access-waiting-${theme}.png`);
  });
}

// Leaving a terminal parks its view instead of destroying it: coming back
// shows the same instance, which kept its size and took the output meanwhile,
// and its WebGL renderer (when the browser has one) instead of building another.
test('terminal keeps running while another page is shown', async ({ page, openDemo }) => {
  await openDemo('light');
  await page.getByRole('button', { name: '打开右侧面板' }).click();
  await page.getByRole('button', { name: '新建工作台标签' }).click();
  await page.getByRole('menuitem', { name: '终端' }).click();
  await expect(page.getByRole('button', { name: '停止终端' })).toBeEnabled();
  const terminal = page.getByRole('application').locator('.xterm');
  await expect(terminal).toBeVisible();
  await settle(page);
  await terminal.evaluate((element) => { element.dataset.kept = 'yes'; });
  const canvas = page.locator('.xterm-screen canvas');
  const webgl = await canvas.count() > 0;
  if (webgl) await canvas.first().evaluate((element) => { element.dataset.kept = 'yes'; });
  const before = await page.locator('.xterm-screen').boundingBox();

  const rows = page.getByRole('grid', { name: '对话' }).getByRole('row');
  await rows.filter({ hasNotText: '重构结账页表单校验' }).first().click();
  await expect(page.locator('.xterm[data-kept]')).toHaveCount(0);
  await settle(page);
  await rows.filter({ hasText: '重构结账页表单校验' }).click();
  await expect(page.locator('.xterm[data-kept]')).toBeVisible();
  if (webgl) await expect(page.locator('.xterm-screen canvas[data-kept]')).toHaveCount(1);
  await settle(page);
  expect(await page.locator('.xterm-screen').boundingBox()).toEqual(before);

  // Closing the panel must not squeeze the terminal to the closing widths.
  await page.getByRole('button', { name: '关闭右侧面板' }).click();
  await page.waitForTimeout(300);
  await page.getByRole('button', { name: '打开右侧面板' }).click();
  await settle(page);
  expect(await page.locator('.xterm-screen').boundingBox()).toEqual(before);
});

// `@terminal:` lists open sidebar terminals; picking one snapshots its current
// output into a Markdown file attachment capsule, and triggering again adds a
// second independent snapshot.
test('@terminal attaches sidebar terminal output as a Markdown file', async ({ page, openDemo }) => {
  await openDemo('light');
  await page.getByRole('button', { name: '打开右侧面板' }).click();
  await page.getByRole('button', { name: '新建工作台标签' }).click();
  await page.getByRole('menuitem', { name: '终端' }).click();
  await expect(page.locator('.xterm-screen')).toBeVisible();
  await expect(page.getByRole('button', { name: '停止终端' })).toBeEnabled();
  await settle(page);

  const composer = page.getByRole('textbox', { name: '消息输入' });
  await composer.click();
  await page.keyboard.type('@');
  const terminalType = page.getByRole('menuitem', { name: /@terminal:/ });
  await expect(terminalType).toBeVisible();
  await terminalType.click();

  const terminalOption = page.getByRole('menuitem', { name: /终端 1/ });
  await expect(terminalOption).toBeVisible();
  await settle(page);
  const latencyRow = page.getByRole('textbox', { name: '终端路径' }).locator('xpath=ancestor::div[contains(@class,"mb-3")][1]');
  await expect(page).toHaveScreenshot('composer-terminal-mention.png', { mask: [...volatile(page), latencyRow] });

  await terminalOption.click();
  const firstChip = page.locator('.composer-ref__label', { hasText: '终端 1.md' });
  await expect(firstChip).toBeVisible();

  await firstChip.click();
  const preview = page.getByRole('dialog', { name: '附件预览' });
  await expect(preview).toBeVisible();
  await expect(preview.locator('textarea')).toHaveValue(/# 终端 1[\s\S]*3 modules transformed\./);
  await preview.getByRole('button', { name: '关闭' }).last().click();
  await expect(preview).toBeHidden();

  await composer.click();
  await page.keyboard.type(' @terminal:');
  await expect(terminalOption).toBeVisible();
  await terminalOption.click();
  await expect(page.locator('.composer-ref__label', { hasText: '终端 1 2.md' })).toBeVisible();
});

// The terminal font picker lists the installed fixed-pitch families; the
// Local Font Access API is stubbed so the list does not depend on the host.
// The tour's later steps, its last card, and the replay from Settings.
test('first-run tour: last step and replay', async ({ page, openDemo }) => {
  await openDemo('light', 'tour=1', 'home');
  await page.getByRole('dialog', { name: '欢迎使用 TodeX' }).getByRole('button', { name: '开始了解' }).click();
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowRight');
  const tools = page.getByRole('dialog', { name: '终端与计划' });
  await expect(tools).toContainText('5 / 7');
  await settle(page);
  await expect(page).toHaveScreenshot('tour-tools.png', { mask: volatile(page) });
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowRight');
  const done = page.getByRole('dialog', { name: '准备就绪' });
  await expect(done).toContainText('7 / 7');
  await settle(page);
  await expect(page).toHaveScreenshot('tour-done.png', { mask: volatile(page) });
  await done.getByRole('button', { name: '完成' }).click();
  await expect(done).toBeHidden();

  await page.getByRole('button', { name: '设置', exact: true }).click();
  await page.getByRole('dialog', { name: '设置' }).getByRole('button', { name: '重新查看' }).click();
  // Settings closes and the tour starts over on the home page.
  await expect(page.getByRole('dialog', { name: '欢迎使用 TodeX' })).toContainText('1 / 7');
  await expect(page.getByRole('dialog', { name: '设置' })).toBeHidden();
});

// A narrow window opens the sidebar drawer so the tour can point into it.
test('first-run tour on a narrow window', async ({ page, openDemo }) => {
  await page.setViewportSize({ width: 600, height: 860 });
  await openDemo('light', 'tour=1', 'home');
  await page.getByRole('dialog', { name: '欢迎使用 TodeX' }).getByRole('button', { name: '开始了解' }).click();
  await expect(page.getByRole('dialog', { name: '先连接后端' })).toContainText('2 / 7');
  await settle(page);
  await expect(page).toHaveScreenshot('tour-narrow.png', { mask: volatile(page) });
});

test('settings: terminal font picker', async ({ page, openDemo }) => {
  await page.addInitScript(() => {
    const families = ['Courier New', 'DejaVu Sans Mono', 'Liberation Mono', 'Noto Sans', 'Times New Roman'];
    Object.assign(window, { queryLocalFonts: async () => families.map((family) => ({ family })) });
  });
  await openDemo('light');
  await page.getByRole('button', { name: '设置', exact: true }).click();
  await settingsSection(page, '外观').click();
  const picker = page.getByRole('combobox', { name: '字体' }).last();
  await picker.scrollIntoViewIfNeeded();
  await page.getByRole('button', { name: '显示建议' }).last().click();
  await expect(page.getByRole('option', { name: '默认等宽字体' })).toBeVisible();
  await settle(page);
  await expect(page).toHaveScreenshot('settings-terminal-font-light.png', { mask: volatile(page) });
});

// A Pi provider's per-model editor: input types (image declared) and the
// opened price fold above the thinking levels.
test('settings: Pi provider model options', async ({ page, openDemo }) => {
  await openDemo('light');
  await page.getByRole('button', { name: '设置', exact: true }).click();
  await settingsSection(page, 'CLI 管理').click();
  await page.getByRole('button', { name: 'Pi 设定' }).click();
  await page.getByRole('tab', { name: '账户' }).click();
  await page.getByRole('button', { name: '编辑', exact: true }).click();
  await page.getByRole('button', { name: /^gpt-6\.2-astra/ }).click();
  await page.getByRole('button', { name: /^价格（USD/ }).click();
  await expect(page.getByRole('checkbox', { name: '图片' })).toBeChecked();
  await expect(page.getByRole('textbox', { name: '缓存读' })).toHaveValue('0.25');
  const options = page.getByRole('group', { name: '输入类型' }).locator('xpath=ancestor::div[contains(@class,"rounded-2xl")][1]');
  await settle(page);
  await expect(options).toHaveScreenshot('settings-pi-model-options-light.png');
});

// A new Agent preset: name, description, system prompt and the locked agent,
// model and effort, all left to the caller.
test('settings: agent preset creator', async ({ page, openDemo }) => {
  await openDemo('light');
  await page.getByRole('button', { name: '设置', exact: true }).click();
  await settingsSection(page, 'Agent 预设').click();
  await page.getByRole('button', { name: '新建预设' }).click();
  // A settings subpage: the BoardUI agent creator (avatar, name,
  // description), then the prompt and the locked agent, model and effort.
  const editor = page.getByRole('region', { name: 'Agent 编辑器' });
  await expect(page.getByRole('heading', { name: '新建 Agent 预设' })).toBeVisible();
  await expect(editor.getByRole('group', { name: '表情' })).toBeVisible();
  await expect(page.getByText('设置后调用方不能修改；留空则由调用方决定。')).toBeVisible();
  await editor.getByRole('textbox', { name: '预设名称' }).fill('文档写作');
  await settle(page);
  await expect(page).toHaveScreenshot('settings-agent-preset-create-light.png', { mask: volatile(page) });
});

// A backend without Agent presets yet: the empty state.
test('settings: agent presets empty', async ({ page, openDemo }) => {
  await openDemo('light', 'agent-presets=empty');
  await page.getByRole('button', { name: '设置', exact: true }).click();
  await settingsSection(page, 'Agent 预设').click();
  await expect(page.getByText('还没有 Agent 预设')).toBeVisible();
  await settle(page);
  await expect(page).toHaveScreenshot('settings-agent-presets-empty-light.png', { mask: volatile(page) });
});

// Computer Use's page with the optional agent-desktop engine picked.
test('settings: computer use engine', async ({ page, openDemo }) => {
  await openDemo('light');
  await page.getByRole('button', { name: '设置', exact: true }).click();
  await settingsSection(page, 'Agent 桌面工具').click();
  await page.getByRole('button', { name: /^Computer Use/ }).click();
  // The switch's input is visually hidden behind its track.
  await page.getByRole('switch', { name: '允许 Agent 控制 lumen-devbox' }).check({ force: true });
  await page.getByRole('button', { name: '内置 引擎' }).click();
  await page.getByRole('option', { name: 'agent-desktop（实验）' }).click();
  await expect(page.getByText('已就绪')).toBeVisible();
  await settle(page);
  await expect(page).toHaveScreenshot('settings-computer-use-engine-light.png', { mask: volatile(page) });
});

// The agent camera's page: the switch, macOS's permission, the cameras the
// backend's computer has (with one previewed) and the capture defaults.
test('settings: agent camera', async ({ page, openDemo }) => {
  await openDemo('light');
  await page.getByRole('button', { name: '设置', exact: true }).click();
  await settingsSection(page, 'Agent 桌面工具').click();
  await page.getByRole('button', { name: /^摄像头/ }).click();
  await page.getByRole('button', { name: '预览' }).first().click();
  await expect(page.getByRole('img', { name: 'FaceTime 高清摄像头 的实时预览' })).toBeVisible();
  await settle(page);
  await expect(page).toHaveScreenshot('settings-agent-camera-light.png', { mask: volatile(page) });
});

// The agent browser's page: its engine, Chromium, the workspace profiles and
// the sites it may always open.
test('settings: agent browser', async ({ page, openDemo }) => {
  await openDemo('light');
  await page.getByRole('button', { name: '设置', exact: true }).click();
  await settingsSection(page, 'Agent 桌面工具').click();
  await page.getByRole('button', { name: /^Agent 浏览器/ }).click();
  await expect(page.getByRole('button', { name: 'Chromium 引擎' })).toBeVisible();
  await expect(page.getByText('docs.example.com')).toBeVisible();
  await settle(page);
  await expect(page).toHaveScreenshot('settings-agent-browser-light.png', { mask: volatile(page) });
});

// The same page with site approval turned off: no question per site.
test('settings: agent browser without site approval', async ({ page, openDemo }) => {
  await openDemo('light');
  await page.getByRole('button', { name: '设置', exact: true }).click();
  await settingsSection(page, 'Agent 桌面工具').click();
  await page.getByRole('button', { name: /^Agent 浏览器/ }).click();
  const approval = page.getByRole('button', { name: /站点审核/ });
  await approval.scrollIntoViewIfNeeded();
  await approval.click();
  await page.getByRole('option', { name: '无需审核' }).click();
  await expect(page.getByText('对话获准使用浏览器后，打开任何站点都不再询问')).toBeVisible();
  await page.getByText('docs.example.com').scrollIntoViewIfNeeded();
  await settle(page);
  await expect(page).toHaveScreenshot('settings-agent-browser-no-approval-light.png', { mask: volatile(page) });
});

// The same page with the experimental Kitesurf engine picked: no workspace profile.
test('settings: agent browser kitesurf', async ({ page, openDemo }) => {
  await openDemo('light');
  await page.getByRole('button', { name: '设置', exact: true }).click();
  await settingsSection(page, 'Agent 桌面工具').click();
  await page.getByRole('button', { name: /^Agent 浏览器/ }).click();
  await page.getByRole('button', { name: 'Chromium 引擎' }).click();
  await page.getByRole('option', { name: 'Kitesurf（实验）' }).click();
  await expect(page.getByText('已就绪')).toBeVisible();
  await settle(page);
  await expect(page).toHaveScreenshot('settings-agent-browser-kitesurf-light.png', { mask: volatile(page) });
});

// Computer Use on a Mac without its OS permissions, one of them asked for.
test('settings: computer use permissions', async ({ page, openDemo }) => {
  await openDemo('light', 'computer=ungranted');
  await page.getByRole('button', { name: '设置', exact: true }).click();
  await settingsSection(page, 'Agent 桌面工具').click();
  await page.getByRole('button', { name: /^Computer Use/ }).click();
  await page.getByRole('button', { name: '请求授权' }).first().click();
  await expect(page.getByText('等待授权', { exact: true })).toBeVisible();
  await settle(page);
  await expect(page).toHaveScreenshot('settings-computer-use-permissions-light.png', { mask: volatile(page) });
});

// A device group: this device, a second device and the demo backend (its
// hub), plus a device asking to join (approving it compares the
// verification code).
test('settings: backend group with a join request', async ({ page, openDemo }) => {
  await openDemo('light', 'mesh=1');
  await page.getByRole('button', { name: '设置', exact: true }).click();
  await settingsSection(page, '后端组').click();
  await expect(page.getByText('Pixel 9', { exact: true }).first()).toBeVisible();
  await expect(page.getByText('iPhone', { exact: true })).toBeVisible();
  await expect(page.getByText('中心节点', { exact: true })).toBeVisible();
  await settle(page);
  await expect(page).toHaveScreenshot('settings-mesh-group-light.png', { mask: volatile(page) });
  await page.getByRole('button', { name: '批准', exact: true }).first().click();
  await expect(page.getByRole('dialog', { name: '批准 Pixel 9 加入？' })).toBeVisible();
  await settle(page);
  await expect(page).toHaveScreenshot('settings-mesh-approve-light.png', { mask: volatile(page) });
  await page.getByRole('dialog', { name: '批准 Pixel 9 加入？' }).getByRole('button', { name: '取消', exact: true }).click();
  await page.getByRole('button', { name: 'MBP 的组设置' }).click();
  await expect(page.getByRole('dialog', { name: 'MBP 的组设置' })).toBeVisible();
  // A hub always relays: its relay role is fixed.
  await expect(page.getByRole('dialog', { name: 'MBP 的组设置' }).getByRole('switch', { name: '中心节点' })).toBeChecked();
  await settle(page);
  await expect(page).toHaveScreenshot('settings-mesh-node-light.png', { mask: volatile(page) });
  // The group's name for the node is editable; an empty one cannot be saved.
  const nodeDialog = page.getByRole('dialog', { name: 'MBP 的组设置' });
  await expect(nodeDialog.getByRole('textbox', { name: '名称' })).toHaveValue('MBP');
  await nodeDialog.getByRole('textbox', { name: '名称' }).fill('  ');
  await expect(nodeDialog.getByText('请输入 1 到 80 个字符。', { exact: true })).toBeVisible();
  await expect(nodeDialog.getByRole('button', { name: '保存', exact: true })).toBeDisabled();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog', { name: 'MBP 的组设置' })).toBeHidden();
  // The invite as a QR code a phone scans, above the text to paste.
  await page.getByRole('button', { name: '邀请设备', exact: true }).click();
  await expect(page.getByRole('img', { name: '邀请二维码' })).toBeVisible();
  await settle(page);
  await expect(page).toHaveScreenshot('settings-mesh-invite-light.png', { mask: volatile(page) });
  await page.keyboard.press('Escape');
  // The only backend is a group node, so Backend connections is empty.
  await settingsSection(page, '后端连接').click();
  await expect(page.getByText('还没有点对点后端', { exact: true })).toBeVisible();
  await settle(page);
  await expect(page).toHaveScreenshot('settings-backends-groups-only-light.png', { mask: volatile(page) });
});

// Leaving a group whose final roster one node has not confirmed yet: the
// group stays as leaving until it does, or the user removes it anyway.
test('settings: leaving a backend group', async ({ page, openDemo }) => {
  await openDemo('light', 'mesh=leaving');
  await page.getByRole('button', { name: '设置', exact: true }).click();
  await settingsSection(page, '后端组').click();
  await expect(page.getByText('NAS', { exact: true })).toBeVisible();
  await expect(page.getByText('尚未确认', { exact: true })).toBeVisible();
  await expect(page.getByText('iPhone', { exact: true })).toHaveCount(0);
  await settle(page);
  await expect(page).toHaveScreenshot('settings-mesh-leaving-light.png', { mask: volatile(page) });
  await page.getByRole('button', { name: '从本应用移除', exact: true }).click();
  await expect(page.getByRole('dialog', { name: '不等确认就移除“家里”？' })).toBeVisible();
  await settle(page);
  await expect(page).toHaveScreenshot('settings-mesh-forget-leaving-light.png', { mask: volatile(page) });
});

// This computer's backend is a node of the group and is reached over IPC:
// the group keeps its link to the node as a standby, and the data goes over
// the IPC profile.
test('settings: backend group with this computer over IPC', async ({ page, openDemo }) => {
  await openDemo('light', 'mesh=local');
  await page.getByRole('button', { name: '设置', exact: true }).click();
  await settingsSection(page, '后端组').click();
  await expect(page.getByText('本机 · 数据走 IPC', { exact: true })).toBeVisible();
  // The sidebar's connection tooltip says it too, hidden.
  await expect(page.getByText('已连接', { exact: true }).filter({ visible: true }).first()).toBeVisible();
  await settle(page);
  await expect(page).toHaveScreenshot('settings-mesh-local-light.png', { mask: volatile(page) });
  // Backend connections lists point-to-point backends only: the group's
  // standby link to this computer stays under Backend groups.
  await settingsSection(page, '后端连接').click();
  await expect(page.locator('[data-backend-id="default-backend"]')).toBeVisible();
  await expect(page.locator('[data-backend-id="demo-mesh-standby"]')).toHaveCount(0);
});

// One daemon, one entry: the new-workspace backend picker leaves out
// disabled profiles (the group's standby, a swapped-out loopback one), the
// IPC profile takes its group node's name, and a second profile for the
// same node is merged away.
test('new workspace: each backend listed once, by its group name', async ({ page, openDemo }) => {
  await openDemo('light', 'mesh=duplicates');
  await page.getByRole('button', { name: '设置', exact: true }).click();
  await settingsSection(page, '后端连接').click();
  await expect(page.locator('[data-backend-id="default-backend"]')).toContainText('MBP');
  await page.keyboard.press('Escape');
  // While Settings is still closing it covers the sidebar, and Playwright
  // scrolls the sidebar as it retries the click.
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await page.getByRole('complementary').getByRole('button', { name: '新建工作区' }).first().click();
  const dialog = page.getByRole('dialog');
  // It starts on an offered backend, not the active disabled standby.
  await expect(dialog.getByRole('button', { name: /连接后端/ })).toContainText('MBP · todex-ipc://local');
  await dialog.getByRole('button', { name: /连接后端/ }).click();
  const options = page.getByRole('option');
  await expect(options).toHaveCount(1);
  await expect(options.first()).toHaveText('MBP · todex-ipc://local');
  await settle(page);
  await expect(page).toHaveScreenshot('new-workspace-backends-light.png', { mask: volatile(page) });
});

// The side chat's title lists this workspace's other conversations; picking
// one shows it in the same tab, without a live reference to the main one.
test('side chat: pick an existing conversation', async ({ page, openDemo }) => {
  await openDemo('light');
  await page.getByRole('button', { name: '打开右侧面板' }).click();
  await settle(page);
  await page.getByRole('button', { name: '新建工作台标签' }).click();
  await page.getByRole('menuitem', { name: '对话' }).click();
  await page.getByRole('button', { name: '选择侧边对话' }).click();
  await expect(page.getByRole('menuitem', { name: '为订单列表加分页' })).toBeVisible();
  // The main conversation is never offered.
  await expect(page.getByRole('menuitem', { name: '重构结账页表单校验' })).toHaveCount(0);
  await settle(page);
  await expect(page).toHaveScreenshot('side-chat-picker-light.png', { mask: volatile(page) });
  await page.getByRole('menuitem', { name: '为订单列表加分页' }).click();
  await expect(page.getByRole('button', { name: '实时引用主对话' })).toBeVisible();
  await page.mouse.move(0, 0);
  await settle(page);
  await expect(page).toHaveScreenshot('side-chat-existing-light.png', { mask: volatile(page) });
});

// With a side chat on screen, a selection in the main chat can be quoted
// into it as well as into the main composer.
test('side chat: quote the main chat selection into it', async ({ page, openDemo }) => {
  await openDemo('light');
  const sideButton = page.getByRole('button', { name: '添加到侧边对话' });
  const selectMainText = () => page.evaluate(() => {
    const paragraphs = Array.from(document.querySelectorAll('[data-message-id] p'));
    const paragraph = paragraphs[paragraphs.length - 1];
    if (!paragraph) throw new Error('no message paragraph');
    window.getSelection()?.selectAllChildren(paragraph);
  });
  // No side chat open: only the main composer is offered.
  await settle(page);
  await selectMainText();
  await expect(page.getByRole('button', { name: '添加到对话' })).toBeVisible();
  await expect(sideButton).toHaveCount(0);

  await page.getByRole('button', { name: '打开右侧面板' }).click();
  await page.getByRole('button', { name: '新建工作台标签' }).click();
  await page.getByRole('menuitem', { name: '对话' }).click();
  await expect(page.getByRole('textbox', { name: '消息输入' })).toHaveCount(2);
  await page.mouse.move(0, 0);
  await settle(page);
  await selectMainText();
  await expect(sideButton).toBeVisible();
  await expect(page).toHaveScreenshot('side-chat-quote-menu-light.png', { mask: volatile(page) });
  await sideButton.click();
  await expect(page.getByRole('textbox', { name: '消息输入' }).nth(1)).toContainText('浅色和暗色模式');
  await expect(page.getByRole('textbox', { name: '消息输入' }).first()).not.toContainText('浅色和暗色模式');
});

// The agent starts using the backend's computer: by default its live view
// opens as a side-panel tab.
test('computer use live view in the side panel', async ({ page, openDemo }) => {
  await openDemo('light', 'live=computer');
  await expect(page.getByText('Agent 正在操作 lumen-devbox').first()).toBeVisible();
  await expect(page.getByRole('img', { name: '被控制电脑的实时画面' })).toBeVisible();
  await settle(page);
  await expect(page).toHaveScreenshot('computer-live-sidebar-light.png', { mask: volatile(page) });
});

// With "Above the composer" picked for the browser, its live view is pinned
// there and no side-panel tab opens.
test('agent browser live view above the composer', async ({ page, openDemo }) => {
  await page.addInitScript(() => localStorage.setItem('todex.agentDesktop.v1', JSON.stringify({ browserPlacement: 'composer' })));
  await openDemo('light', 'live=browser');
  await expect(page.getByRole('img', { name: 'Agent 最新截图' })).toBeVisible();
  await settle(page);
  await expect(page).toHaveScreenshot('browser-live-composer-light.png', { mask: volatile(page) });
});

// Both live view placement rows on the Computer Use page.
test('settings: live view placement', async ({ page, openDemo }) => {
  await openDemo('light');
  await page.getByRole('button', { name: '设置', exact: true }).click();
  await settingsSection(page, 'Agent 桌面工具').click();
  await page.getByRole('button', { name: /^Computer Use/ }).click();
  await page.getByRole('radio', { name: '输入框上方' }).click();
  await expect(page.getByRole('radio', { name: '输入框上方' })).toBeChecked();
  await settle(page);
  await expect(page).toHaveScreenshot('settings-live-view-placement-light.png', { mask: volatile(page) });
});

// Claude Code's skills: a skill installed as a symlink is tagged and has
// no edit or delete action.
test('settings: Claude Code skills with a linked skill', async ({ page, openDemo }) => {
  await openDemo('light');
  await page.getByRole('button', { name: '设置', exact: true }).click();
  await settingsSection(page, 'CLI 管理').click();
  await page.getByRole('button', { name: /^Claude Code/ }).first().click();
  await page.getByRole('tab', { name: 'MCP / Skill' }).click();
  await expect(page.locator('p', { hasText: /^plan-gate$/ })).toBeVisible();
  await expect(page.getByText('链接', { exact: true })).toBeVisible();
  await settle(page);
  await expect(page).toHaveScreenshot('settings-claude-skills-linked-light.png', { mask: volatile(page) });
});

// Claude Code account editor: drift alert with sync/save-as-new actions,
// model picker with one-click catalog fetch, and optional alias mappings.
test('settings: Claude Code accounts third-party editor and drift actions', async ({ page, openDemo }) => {
  await openDemo('light', 'provider-drift=1');
  await page.getByRole('button', { name: '设置', exact: true }).click();
  await settingsSection(page, 'CLI 管理').click();
  await page.getByRole('button', { name: /^Claude Code/ }).first().click();
  await page.getByRole('tab', { name: '账户' }).click();
  const dialog = page.getByRole('dialog', { name: '设置' });
  await expect(dialog.getByRole('button', { name: '同步到当前', exact: true })).toBeVisible();
  await expect(dialog.getByRole('button', { name: '另存为新供应商', exact: true })).toBeVisible();
  await dialog.getByRole('button', { name: '编辑', exact: true }).nth(1).click();
  await expect(dialog.getByText('模型映射（可选）')).toBeVisible();
  await dialog.getByRole('button', { name: '获取模型列表', exact: true }).click();
  await expect(dialog.getByText('已从 Base URL 获取 3 个模型')).toBeVisible();
  await dialog.getByRole('button', { name: '保存', exact: true }).scrollIntoViewIfNeeded();
  await settle(page);
  await expect(page).toHaveScreenshot('settings-claude-accounts-editor-light.png', { mask: volatile(page) });
});

// A CLI the backend cannot install: its disabled Install button explains why.
test('settings: CLI install unavailable reason', async ({ page, openDemo }) => {
  await openDemo('light');
  await page.getByRole('button', { name: '设置', exact: true }).click();
  await settingsSection(page, 'CLI 管理').click();
  await page.getByRole('button', { name: /^安装更多/ }).click();
  const row = page.locator('#cli-install-more > div').filter({ hasText: 'Grok Build' });
  await row.locator('span[tabindex="0"]').hover();
  const tooltip = page.getByRole('tooltip');
  await expect(tooltip).toContainText('关闭了设备认证');
  await settle(page);
  await expect(page).toHaveScreenshot('settings-cli-install-unavailable-light.png', { mask: volatile(page) });
});

// SSH settings with the connection approval switched to per command.
test('settings: SSH approval per command', async ({ page, openDemo }) => {
  await openDemo('light');
  await page.getByRole('button', { name: '设置', exact: true }).click();
  await settingsSection(page, 'SSH 连接').click();
  await page.getByRole('radio', { name: '逐条' }).click();
  await expect(page.getByRole('radio', { name: '逐条' })).toBeChecked();
  await settle(page);
  await expect(page).toHaveScreenshot('settings-ssh-approval-command-light.png', { mask: volatile(page) });
});

// `camera_start` asks on a card with a live preview, where the person picks
// the camera and the capture (dynamic by default, or fixed); allowing starts
// the recording view with its Stop button.
for (const theme of ['light', 'dark'] as Theme[]) {
  test(`camera approval card (${theme})`, async ({ page, openDemo }) => {
    await openDemo(theme);
    await page.getByRole('textbox', { name: '消息输入' }).fill('用摄像头看看我的电路板');
    await page.keyboard.press('Enter');
    const title = page.getByText('允许 Agent 使用 lumen-devbox 上的摄像头吗？', { exact: true });
    await expect(title).toBeVisible();
    const card = title.locator('xpath=ancestor::div[contains(@class, "rounded-2xl")][1]');
    await expect(card.getByRole('img', { name: 'FaceTime 高清摄像头 的实时预览' })).toBeVisible();
    await settle(page);
    await expect(card).toHaveScreenshot(`camera-approval-${theme}.png`);
    if (theme === 'light') {
      await card.getByRole('radio', { name: '固定' }).click();
      await expect(card.getByText('每秒帧数')).toBeVisible();
      await settle(page);
      await expect(card).toHaveScreenshot('camera-approval-fixed-light.png');
      await card.getByRole('button', { name: '允许本次' }).click();
      await expect(title).toHaveCount(0);
      const recording = page.getByText('Agent 正在录制 FaceTime 高清摄像头');
      await expect(recording).toBeVisible();
      await expect(page.getByText('摄像头已开始录制，请在镜头前演示，完成后告诉我。')).toBeVisible();
      await settle(page);
      await expect(page).toHaveScreenshot('camera-recording-light.png', { mask: volatile(page) });
      await page.getByRole('button', { name: '停止' }).click();
      await expect(recording).toHaveCount(0);
    }
  });
}

// An agent's first connection to a host asks in the conversation, like the
// browser grant; allowing it lets the command run.
for (const theme of ['light', 'dark'] as Theme[]) {
  test(`SSH host approval card (${theme})`, async ({ page, openDemo }) => {
    await openDemo(theme);
    await page.getByRole('textbox', { name: '消息输入' }).fill('看看 gs-dev 服务器的磁盘');
    await page.keyboard.press('Enter');
    const title = page.getByText('允许 Agent 连接到 gs-dev？', { exact: true });
    await expect(title).toBeVisible();
    const card = title.locator('xpath=ancestor::div[contains(@class, "rounded-2xl")][1]');
    await settle(page);
    await expect(card).toHaveScreenshot(`ssh-host-approval-${theme}.png`);
    await card.getByRole('button', { name: '本对话内允许' }).click();
    await expect(page.getByText('gs-dev 的根分区已用 41%，还有 46G 可用。')).toBeVisible();
    await expect(title).toHaveCount(0);
  });
}

// An agent the conversation called shows under it in the sidebar: working
// while the call runs, then kept under the open conversation.
test('sidebar lists the agents a conversation called', async ({ page, openDemo }) => {
  await openDemo('light');
  await page.getByRole('textbox', { name: '消息输入' }).fill('调用代码审查预设检查结账表单');
  await page.keyboard.press('Enter');
  const sidebar = page.getByRole('grid', { name: '对话' });
  await expect(sidebar.getByRole('row', { name: /^代码审查，(执行中|等待授权)$/ })).toBeVisible();
  await expect(page.getByText('Codex 已完成检查：', { exact: false })).toBeVisible({ timeout: 15_000 });
  await expect(sidebar.getByRole('row', { name: '代码审查，已完成' })).toBeVisible();
  await page.mouse.move(900, 300);
  await settle(page);
  await expect(sidebar).toHaveScreenshot('sidebar-agent-calls-light.png', { mask: volatile(page) });
});

// A side chat reading the main conversation live lists under it in the
// sidebar, like the agents it called, instead of as a conversation of its own.
test('sidebar nests a side chat under the conversation it reads', async ({ page, openDemo }) => {
  await openDemo('light');
  const sidebar = page.getByRole('grid', { name: '对话' });
  const rowsBefore = await sidebar.getByRole('row').count();
  await page.getByRole('button', { name: '打开右侧面板' }).click();
  await page.getByRole('button', { name: '新建工作台标签' }).click();
  await page.getByRole('menuitem', { name: '对话' }).click();
  await expect(page.getByRole('button', { name: '实时引用：重构结账页表单校验' })).toBeVisible();
  // One more row, right below the main conversation's.
  await expect(sidebar.getByRole('row')).toHaveCount(rowsBefore + 1);
  const rows = sidebar.getByRole('row');
  const names = await rows.evaluateAll((items) => items.map((item) => item.getAttribute('aria-label') ?? item.textContent ?? ''));
  const parentIndex = names.findIndex((name) => name.includes('重构结账页表单校验'));
  expect(parentIndex).toBeGreaterThanOrEqual(0);
  await expect(rows.nth(parentIndex + 1).locator('.ps-7')).toHaveCount(1);
  await page.mouse.move(900, 300);
  await settle(page);
  await expect(sidebar).toHaveScreenshot('sidebar-side-chat-light.png', { mask: volatile(page) });
});

// The agents a conversation called, in the Agent calls tab: one row each,
// the preset's avatar and name over the model it works with, and a status
// dot while it runs.
test('agent calls list', async ({ page, openDemo }) => {
  await openDemo('light');
  await page.getByRole('textbox', { name: '消息输入' }).fill('调用代码审查预设检查结账表单');
  await page.keyboard.press('Enter');
  const row = page.getByRole('button', { name: /^代码审查/ });
  await expect(row).toBeVisible();
  await expect(row).toContainText('gpt-5.5-codex · high');
  await expect(row.locator('[aria-label="执行中"], [aria-label="等待授权"]')).toHaveCount(1);
  await expect(page.getByText('Codex 已完成检查：', { exact: false })).toBeVisible({ timeout: 15_000 });
  // A finished call keeps its row and drops the dot.
  await expect(row.locator('[aria-label="执行中"], [aria-label="等待授权"]')).toHaveCount(0);
  await page.mouse.move(0, 0);
  await settle(page);
  await expect(page.getByRole('heading', { name: 'Agent 调用' }).locator('xpath=../..')).toHaveScreenshot('agent-calls-list-light.png');
});

// A row opens the child conversation in a side chat tab: the main view stays
// on the conversation that called it, and the child's own chat carries its
// stop button.
test('agent calls: a row opens the child in a side chat', async ({ page, openDemo }) => {
  await openDemo('light');
  await page.getByRole('textbox', { name: '消息输入' }).fill('调用代码审查预设检查结账表单');
  await page.keyboard.press('Enter');
  await page.getByRole('button', { name: /^代码审查/ }).click();
  // The tab holds the child, whose title names the agent it ran.
  await expect(page.getByRole('button', { name: /^对话 Agent call/ })).toBeVisible();
  await expect(page.getByRole('button', { name: '选择侧边对话' })).toContainText('Agent call · Codex');
  // Two chats side by side: the main conversation keeps its reply.
  await expect(page.getByRole('textbox', { name: '消息输入' })).toHaveCount(2);
  await expect(page.getByText('Codex 已完成检查：', { exact: false })).toBeVisible({ timeout: 15_000 });
  await page.mouse.move(0, 0);
  await settle(page);
  await expect(page).toHaveScreenshot('agent-calls-side-chat-light.png', { mask: volatile(page) });
});

// A background call (`background: true`) returns at once and the turn ends;
// while the called agent runs, the parent stays visibly working and waiting on
// its reply; when it finishes, TodeX's notice wakes the agent.
test('agent calls: a background call wakes the agent', async ({ page, openDemo }) => {
  await openDemo('light');
  await page.getByRole('textbox', { name: '消息输入' }).fill('调用 Codex 在后台检查结账表单');
  await page.keyboard.press('Enter');
  await expect(page.getByText('已让 Codex 在后台检查表单校验', { exact: false })).toBeVisible({ timeout: 15_000 });
  // During the handoff window, the parent shows it is waiting on Codex.
  await expect(page.getByRole('button', { name: /正在等待 Codex.*回应/ })).toBeVisible({ timeout: 15_000 });
  await expect(page.getByRole('button', { name: '停止等待中的子 Agent' })).toBeVisible();
  const notice = page.getByRole('note').filter({ hasText: '后台 Agent 调用已完成' });
  await expect(notice).toBeVisible({ timeout: 15_000 });
  await expect(notice.getByRole('button', { name: 'Agent call · Codex' })).toBeVisible();
  await expect(page.getByText('Codex 的后台检查已完成：', { exact: false })).toBeVisible({ timeout: 15_000 });
  // Once settled, the waiting status and stop button clear.
  await expect(page.getByRole('button', { name: /正在等待 Codex.*回应/ })).toHaveCount(0);
  await expect(page.getByRole('button', { name: '停止等待中的子 Agent' })).toHaveCount(0);
  // The notice text is for the agent, never shown as the user's message.
  await expect(page.getByText('[TodeX] A background agent call', { exact: false })).toHaveCount(0);
  await page.mouse.move(0, 0);
  await settle(page);
  await expect(page).toHaveScreenshot('agent-calls-background-wake-light.png', { mask: volatile(page) });
});

for (const theme of ['light', 'dark'] as Theme[]) {
  test(`agent calls: waiting on a background subagent (${theme})`, async ({ page, openDemo }) => {
    await openDemo(theme, 'agent-calls=waiting');
    // Even before opening the parent conversation, the sidebar marks it working.
    const parentRow = page.getByRole('row', { name: /后台委派子 Agent 检查/ });
    await expect(parentRow.getByLabel('正在工作')).toBeVisible();
    await parentRow.click();
    const waiting = page.getByRole('button', { name: /正在等待 代码审查 回应/ });
    await expect(waiting).toBeVisible();
    await expect(page.getByRole('button', { name: '停止等待中的子 Agent' })).toBeVisible();
    // Finished-reply actions stay hidden on the handoff message while waiting.
    await expect(page.getByRole('button', { name: '复制回复' })).toHaveCount(0);
    // The composer glow stays lit while waiting on the child agent.
    await expect.poll(() => page.locator('.bui-composer-loader-rect').first()
      .evaluate(rect => getComputedStyle(rect.closest('svg')!.parentElement!).opacity)).toBe('1');
    // Expanding reveals the waiting child agent, task summary and controls.
    await waiting.click();
    await expect(page.getByRole('button', { name: '查看子对话' })).toBeVisible();
    await expect(page.getByRole('button', { name: '停止这个 Agent' })).toBeVisible();
    await page.mouse.move(0, 0);
    await settle(page);
    const elapsed = waiting.locator('.tabular-nums');
    await expect(page).toHaveScreenshot(`agent-calls-waiting-${theme}.png`, { mask: [...volatile(page), elapsed] });
  });
}

// A running call can be stopped on its own, from its tool row in the chat
// or its row in the Agent calls tab, without stopping the calling agent:
// both then say the user stopped it, and the agent waits for the user.
test('agent calls: the user stops one running call', async ({ page, openDemo }) => {
  await openDemo('light');
  await page.getByRole('textbox', { name: '消息输入' }).fill('调用代码审查预设检查结账表单');
  await page.keyboard.press('Enter');
  // Unfold the turn's steps to show the call's tool row.
  await page.getByRole('button', { name: /委派代理|正在等待|运行 1 个代理/ }).click();
  const stop = page.getByRole('button', { name: '停止这个 Agent' });
  // One on the tool row, one in the Agent calls tab.
  await expect(stop).toHaveCount(2);
  const panel = page.getByRole('heading', { name: 'Agent 调用' }).locator('xpath=../..');
  await panel.getByRole('button', { name: '停止这个 Agent' }).click();
  await expect(page.getByText('你停下了 Codex 的调用。', { exact: false })).toBeVisible({ timeout: 15_000 });
  await expect(stop).toHaveCount(0);
  await expect(panel.getByRole('button', { name: /^代码审查/ })).toContainText('已被你停止');
  await expect(page.getByText('已被你停止', { exact: true })).toBeVisible();
  await page.mouse.move(0, 0);
  await settle(page);
  await expect(panel).toHaveScreenshot('agent-calls-stopped-list-light.png');
  await expect(page).toHaveScreenshot('agent-calls-stopped-chat-light.png', { mask: volatile(page) });
});

// An agent's `ssh_upload` shows in the Agent SSH tab as a transfer: both
// ends, the size and the host-side SHA-256 check instead of a command line.
for (const theme of ['light', 'dark'] as Theme[]) {
  test(`agent SSH upload run (${theme})`, async ({ page, openDemo }) => {
    await openDemo(theme);
    await page.getByRole('textbox', { name: '消息输入' }).fill('把新编译的 lumen-server 上传到 gs-dev 服务器');
    await page.keyboard.press('Enter');
    await page.getByRole('button', { name: '本对话内允许' }).click();
    await expect(page.getByText('新的 lumen-server 已上传并核对 SHA-256。', { exact: false })).toBeVisible();
    const card = page.locator('article[data-ssh-exec]').filter({ has: page.locator('[data-ssh-transfer="upload"]') });
    await expect(card.getByText('已在 gs-dev 上核对 SHA-256')).toBeVisible();
    await settle(page);
    // The start time follows the running clock; everything else is fixed.
    await expect(card).toHaveScreenshot(`ssh-exec-upload-${theme}.png`, { mask: [card.getByText(/^\d\d:\d\d:\d\d$/)] });
  });
}

// Terminal screen: host cards (name and user, no addresses), then a host's right-click menu.
async function openTerminalHosts(page: Page, openDemo: (theme?: Theme, query?: string) => Promise<void>, theme: Theme) {
  await openDemo(theme);
  await page.getByRole('button', { name: '终端', exact: true }).click();
  await expect(page.getByRole('listitem', { name: 'gs-dev' })).toBeVisible();
}

for (const theme of ['light', 'dark'] as const) {
  test(`terminal host list (${theme})`, async ({ page, openDemo }) => {
    await openTerminalHosts(page, openDemo, theme);
    // Hovering a row reveals its edit and more buttons.
    await page.getByRole('listitem', { name: 'pp-lax' }).hover();
    await expect(page.getByRole('button', { name: '编辑 pp-lax' })).toBeVisible();
    await settle(page);
    await expect(page).toHaveScreenshot(`terminal-hosts-${theme}.png`, { mask: volatile(page) });
  });
}

test('terminal host context menu', async ({ page, openDemo }) => {
  await openTerminalHosts(page, openDemo, 'light');
  await page.getByRole('listitem', { name: 'gs-dev' }).getByRole('heading', { name: 'gs-dev' }).click({ button: 'right' });
  const menu = page.getByRole('menu', { name: 'gs-dev 的更多操作' });
  await expect(menu.getByRole('menuitemcheckbox', { name: 'Agent 访问' })).toHaveAttribute('aria-checked', 'true');
  await expect(menu.getByRole('menuitem', { name: '遗忘指纹' })).toBeVisible();
  await settle(page);
  await expect(page).toHaveScreenshot('terminal-host-menu-light.png', { mask: volatile(page) });
});

test('terminal host forget fingerprint confirmation', async ({ page, openDemo }) => {
  await openTerminalHosts(page, openDemo, 'light');
  await page.getByRole('listitem', { name: 'gs-dev' }).getByRole('heading', { name: 'gs-dev' }).click({ button: 'right' });
  await page.getByRole('menu', { name: 'gs-dev 的更多操作' }).getByRole('menuitem', { name: '遗忘指纹' }).click();
  const dialog = page.getByRole('dialog', { name: '遗忘 gs-dev 的主机指纹？' });
  await expect(dialog).toBeVisible();
  await settle(page);
  await expect(page).toHaveScreenshot('terminal-host-forget-fingerprint-light.png', { mask: volatile(page) });
  await dialog.getByRole('button', { name: '遗忘指纹' }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByText('已遗忘 gs-dev 的主机指纹')).toBeVisible();
});

test('ssh terminal context menu supports forgetting fingerprint', async ({ page, openDemo }) => {
  await openTerminalHosts(page, openDemo, 'light');
  await page.getByRole('listitem', { name: 'gs-dev' }).getByRole('heading', { name: 'gs-dev' }).dblclick();
  const xterm = page.getByRole('application', { name: '交互式终端' });
  await expect(xterm).toBeVisible();
  await xterm.click({ button: 'right' });
  const menu = page.getByRole('menu', { name: '终端操作' });
  await expect(menu.getByRole('menuitem', { name: '遗忘指纹' })).toBeVisible();
  await settle(page);
  const latencyRow = page.getByRole('button', { name: '停止终端' }).locator('xpath=ancestor::div[contains(@class,"mb-3")][1]');
  await expect(page).toHaveScreenshot('ssh-terminal-context-menu-light.png', { mask: [...volatile(page), latencyRow] });
  await menu.getByRole('menuitem', { name: '遗忘指纹' }).click();
  const dialog = page.getByRole('dialog', { name: '遗忘 gs-dev 的主机指纹？' });
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', { name: '遗忘指纹' }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByText('已遗忘 gs-dev 的主机指纹')).toBeVisible();
});

async function openTerminalKeys(page: Page, openDemo: (theme?: Theme, query?: string) => Promise<void>, theme: Theme) {
  await openTerminalHosts(page, openDemo, theme);
  await page.getByRole('tab', { name: '密钥' }).click();
  await expect(page.getByRole('heading', { name: 'deploy_2026' })).toBeVisible();
}

for (const theme of ['light', 'dark'] as const) {
  test(`terminal key list (${theme})`, async ({ page, openDemo }) => {
    await openTerminalKeys(page, openDemo, theme);
    await settle(page);
    await expect(page).toHaveScreenshot(`terminal-keys-${theme}.png`, { mask: volatile(page) });
  });
}

// Deploying a key: the password host is picked by default, the key host and
// the read-only host are listed with their state.
test('terminal key deploy dialog', async ({ page, openDemo }) => {
  await openTerminalKeys(page, openDemo, 'light');
  await page.getByRole('button', { name: '将 deploy_2026 部署到主机' }).click();
  const dialog = page.getByRole('dialog', { name: '部署 deploy_2026 到主机' });
  await expect(dialog.getByRole('checkbox', { name: 'pp-lax' })).toBeChecked();
  await expect(dialog.getByRole('checkbox', { name: 'build-box' })).toBeDisabled();
  await settle(page);
  await expect(page).toHaveScreenshot('terminal-key-deploy-light.png', { mask: volatile(page) });
});

// Overwriting a key host and turning off password login both need a
// confirmation first.
test('terminal key deploy confirmation', async ({ page, openDemo }) => {
  await openTerminalKeys(page, openDemo, 'light');
  await page.getByRole('button', { name: '将 deploy_2026 部署到主机' }).click();
  const dialog = page.getByRole('dialog', { name: '部署 deploy_2026 到主机' });
  // React Aria hides the inputs; their labels take the click.
  await dialog.getByRole('listitem').filter({ hasText: 'gs-dev' }).locator('label').click();
  await dialog.getByText(/^关闭服务器的密码登录/).click();
  await dialog.getByRole('button', { name: '部署到 2 台主机' }).click();
  await expect(page.getByRole('dialog', { name: '确认部署' })).toBeVisible();
  await settle(page);
  await expect(page).toHaveScreenshot('terminal-key-deploy-confirm-light.png', { mask: volatile(page) });
});

// Generating a hybrid post-quantum key updates the default file name and shows
// the OpenSSH 10.6+ server requirement hint.
test('terminal key generate dialog (post-quantum)', async ({ page, openDemo }) => {
  await openTerminalKeys(page, openDemo, 'light');
  await page.getByRole('button', { name: '生成密钥' }).click();
  const dialog = page.getByRole('dialog', { name: '生成 SSH 密钥' });
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', { name: /算法/ }).click();
  await page.getByRole('option', { name: /ML-DSA-44 \+ Ed25519/ }).click();
  await expect(dialog.getByRole('textbox', { name: '文件名' })).toHaveValue('id_mldsa44_ed25519');
  await expect(dialog.getByText(/OpenSSH 10\.6\+/)).toBeVisible();
  await settle(page);
  await expect(page).toHaveScreenshot('terminal-key-generate-pq-light.png', { mask: volatile(page) });
});

// Testing an SSH host reports the negotiated KEX algorithm and PQ protection badge.
test('terminal host test shows negotiated post-quantum KEX', async ({ page, openDemo }) => {
  await openTerminalHosts(page, openDemo, 'light');
  await page.getByRole('listitem', { name: 'gs-dev' }).getByRole('button', { name: 'gs-dev 的更多操作' }).click();
  await page.getByRole('menuitem', { name: '测试连接' }).click();
  const row = page.getByRole('listitem', { name: 'gs-dev' });
  await expect(row.getByText('mlkem768x25519-sha256')).toBeVisible();
  await settle(page);
  await expect(page).toHaveScreenshot('terminal-host-test-pq-light.png', { mask: volatile(page) });
});

// Two paired backends (`backends=2`), the second holding slightly different config.
async function openConfigSync(page: Page, openDemo: (theme?: Theme, query?: string, start?: 'conversation' | 'home') => Promise<void>, theme: Theme) {
  await openDemo(theme, 'backends=2');
  await page.getByRole('button', { name: '设置', exact: true }).click();
  await settingsSection(page, '后端连接').click();
  await page.getByRole('button', { name: /^配置同步/ }).click();
  await expect(page.getByText(/^\d+ 项可同步/)).toBeVisible();
}

for (const theme of ['light', 'dark'] as const) {
  test(`config sync: two backends side by side (${theme})`, async ({ page, openDemo }) => {
    await openConfigSync(page, openDemo, theme);
    await settle(page);
    await expect(page).toHaveScreenshot(`config-sync-${theme}.png`, { mask: volatile(page) });
  });
}

test('config sync: both values of an item, secrets hidden', async ({ page, openDemo }) => {
  await openConfigSync(page, openDemo, 'light');
  const mcp = page.getByRole('region', { name: 'MCP' });
  await mcp.getByRole('button', { name: '查看内容' }).last().click();
  await expect(mcp.getByText('"••••"')).toBeVisible();
  await settle(page);
  await expect(page).toHaveScreenshot('config-sync-values-light.png', { mask: volatile(page) });
});

// Claude Code offers Smart next to Implement and Plan.
test('composer work mode menu with Smart', async ({ page, openDemo }) => {
  await openDemo('light');
  await page.getByRole('button', { name: /选择工作模式/ }).click();
  await expect(page.getByRole('option', { name: '智能' })).toBeVisible();
  await settle(page);
  await expect(page).toHaveScreenshot('work-mode-menu-smart-light.png', { mask: volatile(page) });
});

// `@agent:` lists the agent presets; picking one turns the mention into a chip.
test('composer @agent: lists agent presets', async ({ page, openDemo }) => {
  await openDemo('light');
  const composer = page.getByRole('textbox', { name: '消息输入' });
  await composer.click();
  await composer.pressSequentially('请 @agent:');
  await expect(page.getByRole('menuitem', { name: /代码审查/ })).toBeVisible();
  await expect(page.getByRole('menuitem', { name: /设计师/ })).toBeVisible();
  await settle(page);
  await expect(page).toHaveScreenshot('composer-agent-mention-light.png', { mask: volatile(page) });
  await page.getByRole('menuitem', { name: /代码审查/ }).click();
  await expect(composer.locator('[data-token-type="reference"]')).toHaveText(/代码审查/);
  await expect(page.getByRole('menu')).toHaveCount(0);
});

// "Custom…" ends the `@agent:` list: a dialog puts together the agent, model
// and effort, and the chip lands where `@agent:` was typed. Cancelling keeps
// the text and gives the caret back.
test('composer @agent: custom agent dialog', async ({ page, openDemo }) => {
  await openDemo('light');
  const composer = page.getByRole('textbox', { name: '消息输入' });
  await composer.click();
  await composer.pressSequentially('请  看一下');
  for (let step = 0; step < 4; step += 1) await page.keyboard.press('ArrowLeft');
  await page.keyboard.type('@agent:');
  const items = page.getByRole('menuitem');
  await expect(items.last()).toHaveText(/自定义…/);
  await items.last().click();
  const dialog = page.getByRole('dialog', { name: '自定义 Agent' });
  await expect(dialog).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(composer).toBeFocused();
  await expect(composer).toHaveText('请 @agent: 看一下');

  // Typing goes on where it stopped; no preset matches, Custom… still does.
  await page.keyboard.type('zzz');
  await expect(items).toHaveCount(1);
  await page.keyboard.press('Enter');
  await dialog.getByRole('button', { name: /^Agent|Claude Code/ }).first().click();
  await page.getByRole('option', { name: 'Codex CLI' }).click();
  await dialog.getByRole('button', { name: '模型与思考强度' }).click();
  const card = page.getByRole('dialog', { name: '模型与思考强度' });
  await card.getByRole('button', { name: '选择模型' }).click();
  await page.getByText('GPT-5.5 mini', { exact: true }).click();
  await expect(card.getByRole('button', { name: '选择模型' })).toHaveText(/GPT-5\.5 mini/);
  await card.getByRole('slider', { name: '思考强度' }).focus();
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('Escape');
  await expect(card).toHaveCount(0);
  await settle(page);
  await expect(page).toHaveScreenshot('composer-custom-agent-dialog-light.png', { mask: volatile(page) });
  await dialog.getByRole('button', { name: '插入' }).click();
  await expect(dialog).toHaveCount(0);
  await expect(composer).toBeFocused();
  const chip = composer.locator('[data-token-type="reference"]');
  await expect(chip).toHaveText(/Codex CLI · GPT-5\.5 mini · xhigh/);
  await expect(chip.locator('[title]')).toHaveAttribute('title', '@agent:"agent=codex model=gpt-5.5-mini reasoningEffort=xhigh"');
  await page.keyboard.type('X');
  // Right after the chip, not at the end of the draft.
  await expect(composer).toHaveText(/xhigh.*X.*看一下$/);
  await page.keyboard.press('Backspace');
  await settle(page);
  await expect(page).toHaveScreenshot('composer-custom-agent-chip-light.png', { mask: volatile(page) });
  await page.keyboard.press('Enter');
  await expect(page.locator('[data-message-id]').filter({ hasText: 'Codex CLI · GPT-5.5 mini · xhigh' })).toBeVisible();
});

test('composer @agent: custom agent needs Agent Calling', async ({ page, openDemo }) => {
  await openDemo('light', 'agent-calling=off');
  const composer = page.getByRole('textbox', { name: '消息输入' });
  await composer.click();
  await composer.pressSequentially('@agent:');
  await page.getByRole('menuitem', { name: /自定义…/ }).click();
  const dialog = page.getByRole('dialog', { name: '自定义 Agent' });
  await expect(dialog.getByText('需先开启 Agent 调用')).toBeVisible();
  await expect(dialog.getByRole('button', { name: '插入' })).toBeDisabled();
  await settle(page);
  await expect(page).toHaveScreenshot('composer-custom-agent-off-light.png', { mask: volatile(page) });
});

// `/` at the start lists the agent's commands; `@file:` steps into the
// workspace files. Picks become chips, and Backspace takes a chip whole.
test('composer / and @ picks become chips', async ({ page, openDemo }) => {
  await openDemo('light');
  const composer = page.getByRole('textbox', { name: '消息输入' });
  await composer.click();
  await composer.pressSequentially('/');
  await expect(page.getByRole('menu', { name: '命令建议' })).toBeVisible();
  await settle(page);
  await expect(page).toHaveScreenshot('composer-slash-menu-light.png', { mask: volatile(page) });
  await page.keyboard.press('Enter');
  await expect(composer.locator('[data-token-type="command"]')).toBeVisible();
  await composer.pressSequentially('看看 @');
  await page.getByRole('menuitem', { name: /^@file:/ }).click();
  await expect(composer).toContainText('@file:');
  await page.getByRole('menuitem', { name: /@package\.json/ }).click();
  await expect(composer.locator('[data-token-type="reference"]')).toHaveText(/package\.json/);
  await settle(page);
  await expect(page).toHaveScreenshot('composer-chips-light.png', { mask: volatile(page) });
  await composer.press('Backspace');
  await composer.press('Backspace');
  await expect(composer.locator('[data-token-type="reference"]')).toHaveCount(0);
});

// `@` searches nothing until a type is chosen: `@foo` matches no type and
// asks for one instead of listing files, and `@fo` narrows to `@folder:`.
test('composer @ asks for a type before searching', async ({ page, openDemo }) => {
  await openDemo('light');
  const composer = page.getByRole('textbox', { name: '消息输入' });
  await composer.click();
  await composer.pressSequentially('看看 @fo');
  await expect(page.getByRole('menuitem')).toHaveText([/^@folder:/]);
  await composer.pressSequentially('o');
  await expect(page.getByText('请先选择类型，例如 @file: 或 @folder:')).toBeVisible();
  // Only the disabled hint row is left: no type and no file rows.
  await expect(page.getByRole('menuitem')).toHaveText(['请先选择类型，例如 @file: 或 @folder:']);
  await settle(page);
  await expect(page).toHaveScreenshot('composer-reference-type-first-light.png', { mask: volatile(page) });
});

// A smart conversation after its plan was approved: one quiet handoff line,
// and the composer runs the execute stage's model with auto-approval.
test('smart conversation with a plan handoff', async ({ page, openDemo }) => {
  await openDemo('light');
  await page.getByText('design-tokens', { exact: true }).click();
  await page.getByText('拆分主题构建脚本').first().click();
  await expect(page.getByRole('note').filter({ hasText: '已批准计划，已切换到 Opus · 自动审批执行' })).toBeVisible();
  await expect(page.getByRole('button', { name: /选择工作模式/ })).toContainText('智能 · 执行中');
  await settle(page);
  await expect(page).toHaveScreenshot('smart-plan-handoff-light.png', { mask: volatile(page) });
});

// Pi plans on its own stages too; it has no auto-approval, so the plan card
// and the handoff line say it executes with full access.
test('smart conversation with Pi', async ({ page, openDemo }) => {
  await openDemo('light');
  await page.getByText('为订单列表加分页').first().click();
  const modeButton = page.getByRole('button', { name: /选择工作模式/ });
  await modeButton.click();
  await page.getByRole('option', { name: '智能' }).click();
  await expect(modeButton).toContainText('智能 · 计划中');
  await page.getByRole('textbox', { name: '消息输入' }).fill('先给导出加进度提示出个计划');
  await page.keyboard.press('Enter');
  await expect(page.getByText('完整计划见上方。批准后切换到 Pi Default，以完全访问执行。')).toBeVisible();
  await page.getByRole('button', { name: '批准计划' }).click();
  await expect(page.getByRole('note').filter({ hasText: '已批准计划，已切换到 Pi Default · 以完全访问执行' })).toBeVisible();
  await expect(page.getByText('计划已批准，开始实施第 1 步。')).toBeVisible();
  await expect(modeButton).not.toContainText('智能');
  await settle(page);
  await expect(page).toHaveScreenshot('smart-plan-handoff-pi-light.png', { mask: volatile(page) });
});

// The same smart conversation taking on a new task: Claude enters Plan mode
// on its own (`plan_reentered`), so it plans again on the plan model and the
// composer shows the planning stage.
test('smart conversation re-entering planning', async ({ page, openDemo }) => {
  await openDemo('light');
  await page.getByText('design-tokens', { exact: true }).click();
  await page.getByText('拆分主题构建脚本').first().click();
  await expect(page.getByRole('button', { name: /选择工作模式/ })).toContainText('智能 · 执行中');
  await page.getByRole('textbox', { name: '消息输入' }).fill('先给导出加进度提示出个计划');
  await page.keyboard.press('Enter');
  await expect(page.getByRole('note').filter({ hasText: /^Claude 重新进入计划，已切换到 .+ 规划$/ })).toBeVisible();
  await expect(page.getByText('计划待批准', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: /选择工作模式/ })).toContainText('智能 · 计划中');
  await settle(page);
  await expect(page).toHaveScreenshot('smart-plan-reentered-light.png', { mask: volatile(page) });
});

// Smart is one-shot: approving that plan executes it in the same turn, and
// once the turn completes the composer is back on Implement.
test('smart conversation returns to Implement after executing', async ({ page, openDemo }) => {
  await openDemo('light');
  await page.getByText('design-tokens', { exact: true }).click();
  await page.getByText('拆分主题构建脚本').first().click();
  await page.getByRole('textbox', { name: '消息输入' }).fill('先给导出加进度提示出个计划');
  await page.keyboard.press('Enter');
  const modeButton = page.getByRole('button', { name: /选择工作模式/ });
  await expect(modeButton).toContainText('智能 · 计划中');
  await page.getByRole('button', { name: '批准计划' }).click();
  await expect(page.getByText('计划已批准，开始实施第 1 步。')).toBeVisible();
  await expect(modeButton).not.toContainText('智能');
  await expect(modeButton).toContainText('执行');
});

// A plan handed in for approval (Claude ExitPlanMode as a plan review): the
// plan is its own timeline row and the composer card approves it or sends
// requested changes back.
for (const theme of ['light', 'dark'] as Theme[]) {
  test(`plan review (${theme})`, async ({ page, openDemo }) => {
    await openDemo(theme);
    await page.getByText('design-tokens', { exact: true }).click();
    await page.getByText('拆分主题构建脚本').first().click();
    await page.getByRole('textbox', { name: '消息输入' }).fill('先给导出加进度提示出个计划');
    await page.keyboard.press('Enter');
    const title = page.getByText('计划待批准', { exact: true });
    await expect(title).toBeVisible();
    const plan = page.getByRole('region', { name: '计划' }).filter({ hasText: '给导出加上进度提示' });
    const card = title.locator('xpath=ancestor::div[contains(@class, "rounded-2xl")][1]');
    await settle(page);
    await expect(plan).toHaveScreenshot(`plan-review-plan-${theme}.png`);
    await expect(card).toHaveScreenshot(`plan-review-card-${theme}.png`);
    await card.getByRole('button', { name: '要求修改' }).click();
    await card.getByRole('textbox', { name: '修改意见' }).fill('取消时也要提示用户');
    await card.getByRole('button', { name: '发送修改意见' }).click();
    await expect(page.getByText('好的，我按你的意见修改计划：取消时也要提示用户')).toBeVisible();
    await expect(title).toBeHidden();
  });
}

// `subagents=agy`: a subagent's own steps fold into one row per subagent and
// stay out of the trace's tally, which counts them as agents run.
for (const theme of ['light', 'dark'] as Theme[]) {
  test(`subagent steps fold in the trace (${theme})`, async ({ page, openDemo }) => {
    await openDemo(theme, 'subagents=agy');
    await page.getByText('lumen-api', { exact: true }).click();
    await page.getByText('审查引擎内存占用').first().click();
    const header = page.getByRole('button', { name: '运行 1 条命令 · 运行 2 个代理' });
    const group = header.locator('xpath=ancestor::section[1]');
    await expect(header).toBeVisible();
    await settle(page);
    await expect(group).toHaveScreenshot(`subagent-trace-folded-${theme}.png`);
    await header.click();
    const metal = page.getByRole('button', { name: '子代理 · Metal Reviewer · 2 个工具' });
    await expect(metal).toBeVisible();
    await expect(page.getByRole('button', { name: '子代理 · 2 个工具' })).toBeVisible();
    // The subagent's own calls only show once its row opens.
    await expect(page.getByText('cargo bench -p siforge-metal --bench alloc')).toHaveCount(0);
    await metal.click();
    await expect(page.getByText('cargo bench -p siforge-metal --bench alloc')).toBeVisible();
    await settle(page);
    await expect(group).toHaveScreenshot(`subagent-trace-expanded-${theme}.png`);
  });
}

// `approval=acp`: what an ACP agent asks to do (command, files, arguments),
// not just that it asks.
for (const theme of ['light', 'dark'] as Theme[]) {
  test(`ACP tool approvals (${theme})`, async ({ page, openDemo }) => {
    await openDemo(theme, 'approval=acp');
    await page.getByText('清理构建缓存').first().click();
    for (const [name, detail] of [
      ['command', 'rm -rf dist .cache && pnpm build'],
      ['file', '/Users/demo/lumen-web/CHANGELOG.md'],
      ['tool', '"libraryId": "/vitejs/vite"'],
    ]) {
      const card = page.getByText(detail).locator('xpath=ancestor::div[contains(@class, "rounded-2xl")][1]');
      await expect(card).toBeVisible();
      await settle(page);
      await expect(card).toHaveScreenshot(`acp-approval-${name}-${theme}.png`);
    }
    await expect(page.getByText('Allow ACP tool call?')).toHaveCount(0);
  });
}

test('fork from an earlier reply', async ({ page, openDemo }) => {
  await openDemo('light');
  await page.getByText('design-tokens', { exact: true }).click();
  await page.getByText('同步 HeroUI 主题变量').first().click();
  await page.getByRole('button', { name: '从这条回复分叉' }).first().click();
  await expect(page.getByRole('dialog')).toBeVisible();
  await settle(page);
  await expect(page).toHaveScreenshot('fork-from-reply-light.png', { mask: volatile(page) });
});

// A reply whose turn has a workspace checkpoint can be rolled back to: the
// dialog previews the files that change and those snapshots leave out, and
// the rollback leaves one quiet line in the conversation.
test('roll back to an earlier reply', async ({ page, openDemo }) => {
  await openDemo('light');
  await page.getByText('design-tokens', { exact: true }).click();
  await page.getByText('同步 HeroUI 主题变量').first().click();
  await page.getByRole('button', { name: '回滚到此处' }).first().click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByText('packages/tokens/dist/tokens.css')).toBeVisible();
  await expect(dialog.getByText('design/export.fig')).toBeVisible();
  await settle(page);
  await expect(page).toHaveScreenshot('rollback-to-reply-light.png', { mask: volatile(page) });
  await dialog.getByRole('button', { name: '回滚', exact: true }).click();
  await expect(page.getByText('工作区文件已回滚（3 个文件）')).toBeVisible();
});

// End-to-end encrypted history this device cannot read: a turn it holds no
// key for, and one whose content failed its integrity check, each one quiet
// line.
test('unreadable encrypted history', async ({ page, openDemo }) => {
  await openDemo('light', 'history=unreadable');
  await expect(page.getByRole('note').filter({ hasText: '此设备尚未获授权查看这段历史' })).toBeVisible();
  await expect(page.getByRole('note').filter({ hasText: '这段历史未通过完整性校验，内容已隐藏' })).toBeVisible();
  await settle(page);
  await expect(page).toHaveScreenshot('unreadable-history-light.png', { mask: volatile(page) });
});

// A private send starts a private conversation with the message and the
// composer's agent; the conversation it was typed in stays as it was.
test('private send from the wheel', async ({ page, openDemo }) => {
  await openDemo('light');
  const composer = page.getByRole('textbox', { name: '消息输入' });
  await composer.fill('私下问一句');
  await page.getByRole('button', { name: /^发送/ }).click({ button: 'right' });
  await page.getByRole('menuitem', { name: '隐私对话' }).click();
  await expect(page.getByRole('button', { name: '将作为新的隐私对话发送 · 点击取消' })).toBeVisible();
  // Attachments would be uploaded outside the private conversation.
  await expect(page.getByRole('button', { name: '添加附件' })).toBeDisabled();
  await page.mouse.move(0, 0);
  await settle(page);
  await expect(page).toHaveScreenshot('send-mode-private-light.png', { mask: volatile(page) });
  await composer.press('Enter');
  await expect(page.getByText(/^隐私对话：内容只保存在守护进程内存中/)).toBeVisible();
  await expect(page.getByText('私下问一句').first()).toBeVisible();
  await expect(page.getByRole('grid', { name: '对话' }).getByRole('row', { name: /重构结账页表单校验/ })).toBeVisible();
  await settle(page);
  await expect(page).toHaveScreenshot('private-send-light.png', { mask: volatile(page) });
});

// A new conversation with something typed stays in the list when another one
// opens, text included; one with an empty composer goes.
test('an unsent new conversation stays while its composer has content', async ({ page, openDemo }) => {
  await openDemo('light');
  const composer = page.getByRole('textbox', { name: '消息输入' });
  const sidebar = page.getByRole('grid', { name: '对话' });
  const drafts = sidebar.getByRole('row', { name: /^新对话/ });
  const other = sidebar.getByRole('row', { name: /重构结账页表单校验/ });
  const create = page.getByRole('button', { name: '新建对话', exact: true });

  await create.click();
  await expect(drafts).toHaveCount(1);
  await other.click();
  await expect(drafts).toHaveCount(0);

  await create.click();
  await expect(drafts).toHaveCount(1);
  await composer.fill('还没写完的需求');
  await other.click();
  await expect(composer).toHaveText('');
  await expect(drafts).toHaveCount(1);
  await page.mouse.move(900, 300);
  await settle(page);
  await expect(sidebar).toHaveScreenshot('sidebar-unsent-conversation-light.png', { mask: volatile(page) });

  // Another new conversation does not take over the one with content.
  await create.click();
  await expect(drafts).toHaveCount(2);
  await expect(composer).toHaveText('');
  await other.click();
  await expect(drafts).toHaveCount(1);

  await drafts.click();
  await expect(composer).toHaveText('还没写完的需求');
  await composer.fill('');
  await other.click();
  await expect(drafts).toHaveCount(0);
});

// An empty composer: send does nothing, but its hint shows and the wheel opens.
// Holding send opens the wheel; releasing over an item picks it.
test('send button hint, hold and keyboard', async ({ page, openDemo }) => {
  await openDemo('light');
  const send = page.getByRole('button', { name: /^发送/ });
  await expect(send).toHaveAttribute('aria-disabled', 'true');
  await send.hover();
  await expect(page.getByRole('tooltip')).toHaveText('右键或长按：定时发送、隐私对话');
  await send.click({ force: true });
  await expect(page.getByRole('menu', { name: '发送方式' })).toHaveCount(0);

  const box = (await send.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  const item = page.getByRole('menuitem', { name: '隐私对话' });
  await expect(item).toBeVisible();
  const target = (await item.boundingBox())!;
  await page.mouse.move(target.x + target.width / 2, target.y + target.height / 2, { steps: 4 });
  await page.mouse.up();
  await expect(page.getByRole('menu', { name: '发送方式' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: '将作为新的隐私对话发送 · 点击取消' })).toBeVisible();
  await page.getByRole('button', { name: '将作为新的隐私对话发送 · 点击取消' }).click();
  await expect(page.getByRole('button', { name: /点击取消$/ })).toHaveCount(0);

  await send.focus();
  await page.keyboard.press('Shift+F10');
  await expect(page.getByRole('menuitem', { name: '定时发送' })).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(page.getByRole('menuitem', { name: '隐私对话' })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('menu', { name: '发送方式' })).toHaveCount(0);
  await expect(send).toBeFocused();
});

test.describe('compact window', () => {
  test.use({ viewport: { width: 1024, height: 768 } });

  test('workbench', async ({ page, openDemo }) => {
    await openDemo('light');
    await expect(page).toHaveScreenshot('compact-workbench-light.png', { mask: volatile(page) });
  });

  test('settings', async ({ page, openDemo }) => {
    await openDemo('light');
    await page.getByRole('button', { name: '设置', exact: true }).click();
    await settle(page);
    await expect(page).toHaveScreenshot('compact-settings-light.png', { mask: volatile(page) });
  });
});

// A second backend that never connects (`backends=offline`): its cached
// workspaces leave the list until the button under it reveals them; all
// revealed workspaces appear directly without pagination.
test('sidebar: offline backend workspaces hidden, then revealed', async ({ page, openDemo }) => {
  await openDemo('light', 'backends=offline');
  const sidebar = page.getByRole('complementary');
  const reveal = sidebar.getByRole('button', { name: '显示未连接后端的工作区 (3)' });
  await expect(reveal).toBeVisible();
  await expect(sidebar.getByText('g14-firmware')).toHaveCount(0);
  await settle(page);
  await expect(page).toHaveScreenshot('sidebar-offline-hidden-light.png', { mask: volatile(page) });

  await reveal.click();
  await expect(sidebar.getByText('g14-firmware')).toBeVisible();
  await expect(sidebar.getByText('dotfiles')).toBeVisible();
  await expect(sidebar.getByRole('button', { name: '隐藏未连接后端的工作区 (3)' })).toBeAttached();
  await expect(sidebar.getByRole('navigation', { name: '分页' })).toHaveCount(0);
  // The click leaves the pointer over a row that just moved in; keep its
  // tooltip out of the shot.
  await page.mouse.move(720, 880);
  await settle(page);
  await expect(page).toHaveScreenshot('sidebar-offline-revealed-light.png', { mask: volatile(page) });
});

// Sidebar lists page conversations five rows at a time with BoardUI's
// pagination: the conversation list under it in split layout, and each
// workspace's conversations in the unified tree.
test('sidebar: conversation lists are paged', async ({ page, openDemo }) => {
  await openDemo('light', 'conversations=many');
  const sidebar = page.getByRole('complementary');
  const conversations = sidebar.getByRole('grid', { name: '对话' });
  await expect(conversations.getByRole('row')).toHaveCount(5);
  await sidebar.getByRole('button', { name: '转到第 2 页' }).click();
  await expect(conversations.getByRole('row', { name: /^整理埋点事件命名/ })).toBeVisible();
  await expect(sidebar.getByRole('button', { name: '转到第 2 页' })).toHaveAttribute('aria-current', 'page');
  await page.mouse.move(900, 300);
  await settle(page);
  await expect(sidebar).toHaveScreenshot('sidebar-paging-split-light.png', { mask: volatile(page) });

  await page.getByRole('button', { name: '设置', exact: true }).click();
  await settingsSection(page, '外观').click();
  await page.getByRole('radio', { name: '统一' }).click();
  await page.getByRole('button', { name: '关闭', exact: true }).click();
  const tree = sidebar.getByRole('treegrid');
  await expect(tree.getByRole('row', { name: '补充购物车单元测试' })).toBeVisible();
  await sidebar.getByRole('button', { name: '下一页' }).click();
  await expect(tree.getByRole('row', { name: '整理埋点事件命名' })).toBeVisible();
  await expect(tree.getByRole('row', { name: '补充购物车单元测试' })).toHaveCount(0);
  await page.mouse.move(900, 300);
  await settle(page);
  await expect(sidebar).toHaveScreenshot('sidebar-paging-tree-light.png', { mask: volatile(page) });
});

// Settings > Appearance > List paging switches the lists back to "Show
// more", which adds five rows at a time until "Show less".
test('sidebar: show-more paging setting', async ({ page, openDemo }) => {
  await openDemo('light', 'conversations=many');
  await page.getByRole('button', { name: '设置', exact: true }).click();
  await settingsSection(page, '外观').click();
  await expect(page.getByRole('radio', { name: '分页' })).toBeChecked();
  await page.getByRole('radio', { name: '显示更多' }).click();
  await page.getByRole('button', { name: '关闭', exact: true }).click();
  const sidebar = page.getByRole('complementary');
  const conversations = sidebar.getByRole('grid', { name: '对话' });
  await expect(conversations.getByRole('row')).toHaveCount(5);
  await expect(sidebar.getByRole('navigation', { name: '分页' })).toHaveCount(0);
  await sidebar.getByRole('button', { name: '显示更多 (+5)' }).click();
  await expect(conversations.getByRole('row')).toHaveCount(9);
  await expect(sidebar.getByRole('button', { name: '显示更多 (+5)' })).toHaveCount(0);
  await expect(sidebar.getByRole('button', { name: '收起', exact: true })).toBeVisible();
  await page.mouse.move(900, 300);
  await settle(page);
  await expect(sidebar).toHaveScreenshot('sidebar-paging-more-light.png', { mask: volatile(page) });
});

// Settings > Appearance > Workbench tabs moves the right panel's tabs from
// its side to its top; the panel itself has no toggle.
test('workbench: horizontal tabs setting', async ({ page, openDemo }) => {
  await openDemo('light');
  await page.getByRole('button', { name: '设置', exact: true }).click();
  await settingsSection(page, '外观').click();
  await expect(page.getByRole('radio', { name: '竖排' })).toBeChecked();
  await page.getByRole('radio', { name: '横向' }).click();
  await page.getByRole('button', { name: '关闭', exact: true }).click();
  await page.getByRole('button', { name: '打开右侧面板' }).click();
  await settle(page);
  await page.getByRole('button', { name: '新建工作台标签' }).click();
  await page.getByRole('menuitem', { name: 'Git Diff' }).click();
  await expect(page.getByText('+++ b/src/checkout/schema.ts')).toBeVisible();
  await page.mouse.move(0, 0);
  await settle(page);
  await expect(page).toHaveScreenshot('workbench-horizontal-tabs-light.png', { mask: volatile(page) });
});

// Removing a backend no other profile of its daemon takes over lists the
// workspaces that leave the sidebar with it; confirming drops them.
test('settings: removing a backend lists the workspaces that go with it', async ({ page, openDemo }) => {
  await openDemo('light', 'backends=offline');
  const sidebar = page.getByRole('complementary');
  await sidebar.getByRole('button', { name: '显示未连接后端的工作区 (3)' }).click();
  await expect(sidebar.getByText('g14-firmware')).toBeVisible();
  await page.getByRole('button', { name: '设置', exact: true }).click();
  await settingsSection(page, '后端连接').click();
  await page.getByRole('button', { name: /^G14/ }).click();
  await page.getByRole('button', { name: '删除后端', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: '删除后端“G14”？' });
  await expect(dialog.getByRole('listitem')).toHaveCount(2);
  await expect(dialog.getByText('g14-firmware')).toBeVisible();
  await settle(page);
  await expect(page).toHaveScreenshot('settings-remove-backend-workspaces-light.png', { mask: volatile(page) });
  await dialog.getByRole('button', { name: '删除后端', exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(sidebar.getByText('g14-firmware')).toHaveCount(0);
  await expect(sidebar.getByText('后端配置已移除')).toHaveCount(0);
});

// This computer's backend, running on macOS: the listen card offers to
// keep the Mac awake on AC power, which the setting toggles in place.
test('settings: local backend keeps the host awake', async ({ page, openDemo }) => {
  await openDemo('light', 'localBackend=1');
  await page.getByRole('button', { name: '设置', exact: true }).click();
  await settingsSection(page, '本机 Backend').click();
  const keepAwake = page.getByRole('switch', { name: '接电源时保持唤醒' });
  await expect(keepAwake).toBeChecked();
  await settle(page);
  // settle() parks scrolled panes at their end; bring the listen card back.
  await keepAwake.evaluate((element) => element.scrollIntoView({ block: 'center' }));
  await expect(page).toHaveScreenshot('settings-local-backend-light.png', { mask: volatile(page) });
  await keepAwake.click({ force: true });
  await expect(keepAwake).not.toBeChecked();
});

// A new TodeX container lacks Claude Code: the agent menu offers to install
// it on the first send, and that send shows the install above the composer
// while the message waits. Settings › TodeX Container holds the switch that
// turns this off.
test('container: the first send installs the agent', async ({ page, openDemo }) => {
  await openDemo('light', 'backends=2&container=prepare');
  await page.getByRole('button', { name: '设置', exact: true }).click();
  await settingsSection(page, 'TodeX Container').click();
  const autoSync = page.getByRole('switch', { name: '发起对话时复制 agent 配置' });
  await expect(autoSync).toBeChecked();
  await autoSync.evaluate((element) => element.scrollIntoView({ block: 'center' }));
  await expect(page.getByRole('dialog')).toHaveScreenshot('container-settings-auto-sync-light.png', { mask: volatile(page) });
  await page.keyboard.press('Escape');

  await page.getByRole('button', { name: '新建对话' }).click();
  await page.getByRole('button', { name: '选择 Agent' }).click();
  const claude = page.getByRole('option', { name: 'Claude Code' });
  await expect(claude).toContainText('首次发送时在容器中安装');
  await page.mouse.move(0, 0);
  await expect(page.getByRole('listbox', { name: '选择 Agent' })).toHaveScreenshot('container-agent-installable-light.png');
  await claude.click();
  const composer = page.getByRole('textbox', { name: '消息输入' });
  await composer.fill('给结账页加上地址校验');
  await composer.press('Enter');
  await expect(page.getByRole('status').filter({ hasText: '正在容器中安装 Claude Code' })).toBeVisible();
  await page.mouse.move(0, 0);
  await settle(page);
  await expect(page).toHaveScreenshot('container-first-send-installing-light.png', { mask: volatile(page) });
});

// A conversation longer than one history window opens with only its newest
// turns loaded; the turn outline still lists every turn, and picking the
// first one pages its history in and scrolls to it.
test('turn navigator reaches turns that are not loaded', async ({ page, openDemo }) => {
  await openDemo('light', 'turn-outline');
  await page.getByText('lumen-api', { exact: true }).click();
  await page.getByText('重写鉴权中间件').first().click();
  const navigator = page.getByRole('navigation', { name: '对话快速切换' });
  await expect(navigator.getByRole('button', { name: /^对话\d+$/ })).toHaveCount(12);
  await expect(page.getByText('第 12 步：收尾：合并前自查。')).toBeInViewport();
  const firstPrompt = page.locator('[data-message-id]').filter({ hasText: '第 1 步：梳理现有的路由守卫。' });
  await expect(firstPrompt).toHaveCount(0);
  await navigator.getByRole('button', { name: '对话1', exact: true }).click();
  await expect(firstPrompt).toBeInViewport();
  await expect(navigator.getByRole('button', { name: '对话1', exact: true })).toHaveAttribute('aria-current', 'true');
  // `settle` would scroll the chat back to its end, so only the navigator
  // is captured: every turn listed, the revealed first one current.
  await page.mouse.move(0, 0);
  await expect(navigator).toHaveScreenshot('turn-outline-revealed-light.png');
});

// `links=file`: agy links files with `file:///` URLs; each click opens a
// dedicated File preview tab in the side panel, also for files outside the workspace.
test('agent file:// links open in dedicated File preview tabs', async ({ page, openDemo }) => {
  await openDemo('light', 'links=file');
  await page.getByText('梳理结账校验入口').first().click();
  await page.getByRole('link', { name: '结账 接口.md' }).click();
  await expect(page.getByText('// 结账 接口.md')).toBeVisible();
  await page.getByRole('link', { name: 'schema.ts' }).click();
  await expect(page.getByText('// schema.ts')).toBeVisible();
  await expect(page.getByRole('button', { name: /^文件预览 .*结账 接口\.md$/ })).toBeVisible();
  await expect(page.getByRole('button', { name: /^文件预览 .*schema\.ts$/ })).toBeVisible();
  await page.mouse.move(0, 0);
  await settle(page);
  await expect(page).toHaveScreenshot('file-link-preview-light.png', { mask: volatile(page) });
});

// The Files tab shows only the directory tree without an inline preview split.
test('files tab shows directory only', async ({ page, openDemo }) => {
  await openDemo('light');
  await page.getByRole('button', { name: '打开右侧面板' }).click();
  await page.getByRole('button', { name: '新建工作台标签' }).click();
  await page.getByRole('menuitem', { name: '文件' }).click();
  await expect(page.getByRole('row', { name: 'README.md' })).toBeVisible();
  await expect(page.getByText('选择文件预览')).toHaveCount(0);
  await page.mouse.move(0, 0);
  await settle(page);
  await expect(page).toHaveScreenshot('workbench-files-directory-light.png', { mask: volatile(page) });
});

// Clicking an unsupported format (.pdf) in the Files directory opens a
// dedicated File preview tab showing the incompatible-format notice safely.
test('unsupported file format opens incompatible preview tab', async ({ page, openDemo }) => {
  await openDemo('light');
  await page.getByRole('button', { name: '打开右侧面板' }).click();
  await page.getByRole('button', { name: '新建工作台标签' }).click();
  await page.getByRole('menuitem', { name: '文件' }).click();
  await page.getByRole('row', { name: 'public' }).click();
  await expect(page.getByRole('row', { name: 'terms.pdf' })).toBeVisible();
  await page.getByRole('row', { name: 'terms.pdf' }).click();
  await expect(page.getByText('格式不兼容，无法预览')).toBeVisible();
  await expect(page.getByText('当前格式（.pdf）不在支持预览的安全白名单内。')).toBeVisible();
  await page.mouse.move(0, 0);
  await settle(page);
  await expect(page).toHaveScreenshot('file-preview-incompatible-light.png', { mask: volatile(page) });
});

// Right-clicking a file link in chat opens the same local shell menu as the
// Files sidebar tree (Open, Open With…, Reveal in Finder/File Manager).
test('agent file:// links open context menu on right click', async ({ page, openDemo }) => {
  await openDemo('light', 'links=file');
  await page.getByText('梳理结账校验入口').first().click();
  await page.getByRole('link', { name: '结账 接口.md' }).click({ button: 'right' });
  const menu = page.getByRole('menu', { name: '文件菜单' });
  await expect(menu).toBeVisible();
  await expect(menu.getByRole('menuitem', { name: '打开', exact: true })).toBeVisible();
  await expect(menu.getByRole('menuitem', { name: '打开方式…', exact: true })).toBeVisible();
  await expect(menu.getByRole('menuitem', { name: /在.*中显示/ })).toBeVisible();
  await settle(page);
  await expect(page).toHaveScreenshot('file-link-context-menu-light.png', { mask: volatile(page) });
});

// Third-party Claude Code models: configured models are pinned at the top,
// extra gateway models stay collapsed until "显示更多" loads them on demand.
test('third-party Claude model picker pins configured models and lazy-loads more', async ({ page, openDemo }) => {
  await openDemo('light', 'claude-third-party=1');
  await page.getByRole('button', { name: '选择模型和思考强度' }).click();
  await page.getByRole('button', { name: '选择模型', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: '选择模型' });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole('menuitemradio', { name: 'glm-5p3-flash-ultrafast' })).toBeVisible();
  await expect(dialog.getByRole('menuitemradio', { name: 'accounts/fireworks/models/kimi-k3p1-pro' })).toHaveCount(0);
  const showMore = dialog.getByRole('button', { name: '显示更多' });
  await expect(showMore).toBeVisible();
  await page.mouse.move(0, 0);
  await settle(page);
  await expect(dialog).toHaveScreenshot('model-picker-third-party-collapsed-light.png');

  await showMore.click();
  await expect(dialog.getByRole('menuitemradio', { name: 'accounts/fireworks/models/kimi-k3p1-pro' })).toBeVisible();
  await expect(dialog.getByRole('button', { name: '收起' })).toBeVisible();
  await page.mouse.move(0, 0);
  await settle(page);
  await expect(dialog).toHaveScreenshot('model-picker-third-party-expanded-light.png');
});

// Multiple independent big workspaces, nested workspace folders, and converting
// a single workspace into a workspace folder directly from the sidebar.
test('sidebar: multiple big workspaces, nested folders, and workspace-as-folder', async ({ page, openDemo }) => {
  await openDemo('light');
  const sidebar = page.getByRole('complementary');

  // Set a single workspace as a workspace folder.
  await sidebar.getByRole('row', { name: /design-tokens/ }).click({ button: 'right' });
  await page.getByRole('menuitem', { name: '设为工作区文件夹' }).click();
  await expect(sidebar.getByRole('row', { name: /design-tokens/ })).toContainText('文件夹');

  // Create a nested subfolder inside the migrated Lumen folder.
  await sidebar.getByRole('row', { name: /Lumen/ }).click({ button: 'right' });
  await page.getByRole('menuitem', { name: '新建子文件夹' }).click();
  const folderDialog = page.getByRole('dialog', { name: '新建子文件夹' });
  await folderDialog.getByRole('textbox').fill('客户端');
  await folderDialog.getByRole('button', { name: '保存' }).click();
  await expect(sidebar.getByRole('row', { name: /客户端/ })).toBeVisible();

  // Create a second independent big workspace combining infra-scripts.
  await sidebar.getByRole('button', { name: '新建大工作区' }).click();
  const bigDialog = page.getByRole('dialog', { name: '新建大工作区' });
  await bigDialog.getByRole('textbox').fill('核心研发');
  await bigDialog.getByLabel(/infra-scripts/).check();
  await bigDialog.getByRole('button', { name: '创建' }).click();
  await expect(sidebar.getByRole('treegrid', { name: '核心研发' })).toBeVisible();
  await expect(sidebar.getByRole('treegrid', { name: '核心研发' }).getByRole('row', { name: /infra-scripts/ })).toBeVisible();

  // Dragging a collapsed folder must keep it collapsed instead of toggling open on pointerdown.
  const lumenRow = sidebar.getByRole('row', { name: /Lumen/ });
  await lumenRow.click();
  await expect(lumenRow).toHaveAttribute('aria-expanded', 'false');
  await expect(sidebar.getByRole('row', { name: /客户端/ })).toHaveCount(0);
  const lumenBox = await lumenRow.boundingBox();
  if (!lumenBox) throw new Error('Expected Lumen row bounding box');
  await page.mouse.move(lumenBox.x + lumenBox.width / 2, lumenBox.y + lumenBox.height / 2);
  await page.mouse.down();
  await page.mouse.move(lumenBox.x + lumenBox.width / 2 + 400, lumenBox.y + lumenBox.height / 2, { steps: 4 });
  await expect(lumenRow).toHaveAttribute('aria-expanded', 'false');
  await page.mouse.up();
  await expect(lumenRow).toHaveAttribute('aria-expanded', 'false');
  // Clicking the folder normally still expands it.
  await lumenRow.click();
  await expect(lumenRow).toHaveAttribute('aria-expanded', 'true');
  await expect(sidebar.getByRole('row', { name: /客户端/ })).toBeVisible();

  await page.mouse.move(900, 300);
  await settle(page);
  await expect(sidebar).toHaveScreenshot('sidebar-multi-big-workspaces-light.png', { mask: volatile(page) });
});

test('sidebar: dragging collapsed folders and big workspaces preserves collapsed state', async ({ page, openDemo }) => {
  await openDemo('light');
  const sidebar = page.getByRole('complementary');
  const lumenRow = sidebar.getByRole('row', { name: /Lumen/ });
  await expect(lumenRow).toBeVisible();

  // Collapse Lumen.
  await lumenRow.click();
  await expect(lumenRow).toHaveAttribute('aria-expanded', 'false');

  // Dragging across the disclosure chevron must not expand the folder.
  const chevron = lumenRow.locator('button').first();
  const chevronBox = await chevron.boundingBox();
  if (!chevronBox) throw new Error('Expected Lumen chevron bounding box');
  await page.mouse.move(chevronBox.x + 2, chevronBox.y + chevronBox.height / 2);
  await page.mouse.down();
  await page.mouse.move(chevronBox.x + chevronBox.width - 2, chevronBox.y + chevronBox.height / 2, { steps: 4 });
  await expect(lumenRow).toHaveAttribute('aria-expanded', 'false');
  await page.mouse.up();
  await expect(lumenRow).toHaveAttribute('aria-expanded', 'false');

  // Promoting a collapsed virtual folder into a new BigWorkspace via drop keeps it collapsed.
  const lumenBox = await lumenRow.boundingBox();
  if (!lumenBox) throw new Error('Expected Lumen row bounding box');
  await page.mouse.move(lumenBox.x + lumenBox.width / 2, lumenBox.y + lumenBox.height / 2);
  await page.mouse.down();
  await page.mouse.move(lumenBox.x + lumenBox.width / 2, lumenBox.y + lumenBox.height / 2 + 12, { steps: 3 });
  const newBigDrop = sidebar.locator('[data-new-bigws-drop="true"]');
  await expect(newBigDrop).toBeVisible();
  const dropBox = await newBigDrop.boundingBox();
  if (!dropBox) throw new Error('Expected new-bigws dropzone bounding box');
  await page.mouse.move(dropBox.x + dropBox.width / 2, dropBox.y + dropBox.height / 2, { steps: 5 });
  await page.mouse.up();
  const renameDialog = page.getByRole('dialog', { name: '重命名大工作区' });
  await expect(renameDialog).toBeVisible();
  await renameDialog.getByRole('button', { name: '取消' }).click();
  await expect(renameDialog).toBeHidden();

  const promotedBigRow = sidebar.getByRole('treegrid', { name: 'Lumen' }).getByRole('row', { name: /Lumen/ });
  await expect(promotedBigRow).toHaveAttribute('aria-expanded', 'false');

  // Merging a collapsed BigWorkspace back into the primary BigWorkspace keeps the merged folder collapsed.
  const primarySection = sidebar.locator('[data-bigws-section]').first();
  const promotedBox = await promotedBigRow.boundingBox();
  const primaryBox = await primarySection.boundingBox();
  if (!promotedBox || !primaryBox) throw new Error('Expected BigWorkspace bounding boxes');
  await page.mouse.move(promotedBox.x + promotedBox.width / 2, promotedBox.y + promotedBox.height / 2);
  await page.mouse.down();
  await page.mouse.move(primaryBox.x + primaryBox.width / 2, primaryBox.y + primaryBox.height / 2, { steps: 6 });
  await page.mouse.up();

  const mergedLumenRow = sidebar.getByRole('row', { name: /Lumen/ });
  await expect(mergedLumenRow).toHaveAttribute('aria-expanded', 'false');

  // Normal chevron click and row click still toggle the folder.
  await mergedLumenRow.locator('button').first().click();
  await expect(mergedLumenRow).toHaveAttribute('aria-expanded', 'true');
  await mergedLumenRow.click();
  await expect(mergedLumenRow).toHaveAttribute('aria-expanded', 'false');
});
