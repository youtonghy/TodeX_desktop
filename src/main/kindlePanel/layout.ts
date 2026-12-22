import { createHash } from 'node:crypto';
import { formatClock, formatRelTime, formatTokens, type KindleConversationItem, type KindleSnapshot } from './dataSource.ts';

export type Hitbox = {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  action: string;
  payload?: string;
};

export const REFRESH_INTERVAL_OPTIONS = [5, 10, 30, 60, 120, 180] as const;

export type TapResult = 'ok' | 'exit' | 'config' | { type: 'interval'; seconds: number };

export type DashboardTab = 'home' | 'convs' | 'usage' | 'tasks';

export type RenderedDocument = {
  html: string;
  etag: string;
  fullRefresh: boolean;
  hitboxes: Hitbox[];
};

function esc(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export class KindleDashboardModel {
  tab: DashboardTab = 'home';
  convFilter: 'all' | 'running' | 'waiting' = 'all';
  page = 0;
  landscape = false;
  detailId: string | null = null;
  dayOffset = 0;
  shareMode: 'agent' | 'model' = 'agent';
  battery = -1;
  charging = false;
  hitboxes: Hitbox[] = [];
  partialCount = 0;
  forceFullNext = true;
  lastEtag = '';

  updateDevice(battery?: number, charging?: boolean): void {
    if (typeof battery === 'number' && Number.isInteger(battery) && battery >= -1 && battery <= 100) {
      this.battery = battery;
    }
    if (typeof charging === 'boolean') {
      this.charging = charging;
    }
  }

  /** Maps physical portrait touch (0..599, 0..799) to logical canvas coords. */
  mapTouch(rawX: number, rawY: number): { x: number; y: number } {
    if (!this.landscape) {
      return { x: Math.max(0, Math.min(599, rawX)), y: Math.max(0, Math.min(799, rawY)) };
    }
    return {
      x: Math.max(0, Math.min(799, rawY)),
      y: Math.max(0, Math.min(599, 599 - rawX)),
    };
  }

  applyTap(rawX: number, rawY: number): TapResult {
    const { x, y } = this.mapTouch(rawX, rawY);
    const hit = this.hitboxes.find((box) => x >= box.x1 && x <= box.x2 && y >= box.y1 && y <= box.y2);
    if (!hit) return 'ok';

    const { action, payload } = hit;
    if (action === 'nav:exit') return 'exit';
    if (action === 'edit_server') return 'config';
    if (action.startsWith('interval:')) {
      const seconds = Number(action.slice(9));
      if ((REFRESH_INTERVAL_OPTIONS as readonly number[]).includes(seconds)) {
        return { type: 'interval', seconds };
      }
      return 'ok';
    }
    if (action === 'nav:refresh') {
      this.forceFullNext = true;
    } else if (action.startsWith('nav:')) {
      this.tab = action.slice(4) as DashboardTab;
      this.detailId = null;
      this.page = 0;
      this.forceFullNext = true;
    } else if (action === 'toggle_orient') {
      this.landscape = !this.landscape;
      this.forceFullNext = true;
    } else if (action.startsWith('filter:')) {
      this.tab = 'convs';
      this.detailId = null;
      this.convFilter = action.slice(7) as 'all' | 'running' | 'waiting';
      this.page = 0;
      this.forceFullNext = true;
    } else if (action === 'detail' && payload) {
      this.detailId = payload;
      this.forceFullNext = true;
    } else if (action === 'close_detail') {
      this.detailId = null;
      this.forceFullNext = true;
    } else if (action.startsWith('page:')) {
      this.page = Math.max(0, this.page + Number(action.slice(5)));
    } else if (action.startsWith('day:')) {
      this.dayOffset = Math.min(0, this.dayOffset + Number(action.slice(4)));
    } else if (action.startsWith('share:')) {
      this.shareMode = action.slice(6) as 'agent' | 'model';
    }
    return 'ok';
  }

  build(snap: KindleSnapshot, refreshIntervalSec = 5): RenderedDocument {
    const W = this.landscape ? 800 : 600;
    const H = this.landscape ? 600 : 800;
    const hits: Hitbox[] = [];
    const addHit = (x1: number, y1: number, x2: number, y2: number, action: string, payload?: string) => {
      hits.push({ x1, y1, x2, y2, action, payload });
    };

    const headerH = 54;
    const navH = 58;
    const bodyTop = headerH;
    const bodyBot = H - navH;

    // Header brand logo hitbox (top-left "[T] TodeX" opens Kindle server address editor)
    addHit(0, 0, 124, headerH, 'edit_server');

    // Header orientation button hitbox (top-right, left of clock & optional battery)
    const nowStr = `${String(snap.now.getHours()).padStart(2, '0')}:${String(snap.now.getMinutes()).padStart(2, '0')}`;
    const batStr = this.battery >= 0 ? `${this.charging ? '⚡' : ''}${this.battery}%` : '';
    const rightFixed = 14 + 66 + (batStr ? 56 : 0);
    const oriW = 54;
    const oriX2 = W - rightFixed;
    const oriX1 = oriX2 - oriW;
    addHit(oriX1 - 6, 4, oriX2 + 6, headerH, 'toggle_orient');

    const headerHtml = `
      <div class="header" style="width:${W}px;height:${headerH}px;">
        <div class="header-left">
          <div class="brand-badge">T</div>
          <span class="brand-name">TodeX</span>
          <span class="status-pill ${snap.backendOk ? 'online' : 'offline'}">
            ${snap.backendOk ? `● 在线 ${snap.backendMs}ms` : '○ 后端离线'}
          </span>
          ${snap.procs.length > 0 ? `<span class="proc-meta">${snap.procs.length} 进程</span>` : ''}
        </div>
        <div class="header-right">
          <div class="ori-btn" style="position:absolute;left:${oriX1}px;top:13px;width:${oriW}px;height:28px;">
            ${this.landscape ? '竖屏' : '横屏'}
          </div>
          ${batStr ? `<span class="bat-txt">${esc(batStr)}</span>` : ''}
          <span class="clock-txt">${esc(nowStr)}</span>
        </div>
      </div>`;

    // Bottom Navigation Bar
    const navItems: Array<[string, string]> = [
      ['home', '首页'],
      ['convs', '对话'],
      ['usage', '用量'],
      ['tasks', '待办'],
      ['refresh', '刷新'],
      ['exit', '退出'],
    ];
    const navPad = 8;
    const navGap = 6;
    const navBtnW = Math.floor((W - navPad * 2 - navGap * (navItems.length - 1)) / navItems.length);
    const navButtons = navItems.map(([key, label], i) => {
      const x1 = navPad + i * (navBtnW + navGap);
      const x2 = x1 + navBtnW;
      addHit(x1 - 2, bodyBot, x2 + 2, H, `nav:${key}`);
      const active = this.tab === key && this.detailId === null;
      const cls = active ? 'nav-btn active' : key === 'exit' ? 'nav-btn exit' : 'nav-btn';
      return `<div class="${cls}" style="left:${x1}px;top:9px;width:${navBtnW}px;height:40px;">${label}</div>`;
    }).join('');
    const navHtml = `<div class="nav" style="top:${bodyBot}px;width:${W}px;height:${navH}px;">${navButtons}</div>`;

    // Main Content Area
    let bodyHtml = '';
    if (this.detailId !== null) {
      bodyHtml = this.renderDetail(W, bodyTop, bodyBot, snap, addHit);
    } else if (this.tab === 'home') {
      bodyHtml = this.renderHome(W, bodyTop, bodyBot, snap, addHit);
    } else if (this.tab === 'convs') {
      bodyHtml = this.renderConvs(W, bodyTop, bodyBot, snap, addHit);
    } else if (this.tab === 'usage') {
      bodyHtml = this.renderUsage(W, bodyTop, bodyBot, snap, addHit);
    } else {
      bodyHtml = this.renderTasks(W, bodyTop, bodyBot, snap, refreshIntervalSec, addHit);
    }

    const canvasStyle = this.landscape
      ? 'width:800px;height:600px;transform-origin:0 0;transform:translate(600px,0) rotate(90deg);'
      : 'width:600px;height:800px;';

    const html = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<style>
  * { box-sizing: border-box; margin: 0; padding: 0; }
  html, body { width: 600px; height: 800px; overflow: hidden; background: #fff; color: #000; font-family: "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", "Noto Sans CJK SC", -apple-system, BlinkMacSystemFont, sans-serif; -webkit-font-smoothing: antialiased; }
  .canvas { position: relative; background: #fff; overflow: hidden; }
  .header { position: absolute; left: 0; top: 0; background: #fff; border-bottom: 2px solid #000; display: flex; align-items: center; justify-content: space-between; padding: 0 14px; }
  .header-left { display: flex; align-items: center; gap: 8px; }
  .brand-badge { width: 32px; height: 32px; border-radius: 8px; background: #000; color: #fff; font-size: 20px; font-weight: 700; display: flex; align-items: center; justify-content: center; }
  .brand-name { font-size: 20px; font-weight: 700; letter-spacing: -0.3px; }
  .status-pill { font-size: 13px; font-weight: 700; padding: 4px 10px; border-radius: 12px; border: 1px solid #222; }
  .status-pill.online { background: #eee; color: #000; }
  .status-pill.offline { background: #000; color: #fff; }
  .proc-meta { font-size: 13px; color: #444; }
  .header-right { display: flex; align-items: center; gap: 10px; }
  .ori-btn { border: 1px solid #444; background: #f5f5f5; border-radius: 8px; font-size: 13px; font-weight: 600; display: flex; align-items: center; justify-content: center; }
  .bat-txt { font-size: 13px; color: #222; font-variant-numeric: tabular-nums; }
  .clock-txt { font-size: 20px; font-weight: 700; font-variant-numeric: tabular-nums; min-width: 58px; text-align: right; }
  .nav { position: absolute; left: 0; background: #fff; border-top: 2px solid #000; }
  .nav-btn { position: absolute; border-radius: 10px; border: 1px solid #666; background: #fff; color: #000; font-size: 15px; font-weight: 700; display: flex; align-items: center; justify-content: center; }
  .nav-btn.active { background: #000; color: #fff; border: 2px solid #000; }
  .nav-btn.exit { background: #f0f0f0; border-color: #444; }
  .card { position: absolute; border-radius: 14px; background: #f8f8f8; border: 1px solid #999; overflow: hidden; }
  .card.active { border: 2px solid #000; background: #f6f6f6; }
  .kpi-label { font-size: 13px; color: #3c3c3c; margin-bottom: 4px; }
  .kpi-val { font-size: 24px; font-weight: 700; color: #000; font-variant-numeric: tabular-nums; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .sec-head { height: 38px; padding: 0 14px; border-bottom: 1px solid #dcdcdc; display: flex; align-items: center; gap: 8px; }
  .sec-title { font-size: 15px; font-weight: 700; color: #222; }
  .sec-cnt { font-size: 12px; font-weight: 700; background: #dcdcdc; border: 1px solid #777; border-radius: 8px; padding: 1px 7px; }
  .row { position: absolute; left: 0; right: 0; padding: 0 12px; display: flex; align-items: center; justify-content: space-between; gap: 10px; }
  .row + .row { border-top: 1px solid #d7d7d7; }
  .row-main { min-width: 0; flex: 1; }
  .row-title { font-size: 15px; font-weight: 700; color: #000; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .row-sub { font-size: 12px; color: #555; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; margin-top: 2px; }
  .badge-solid { flex-shrink: 0; background: #000; color: #fff; border-radius: 10px; font-size: 12px; font-weight: 700; padding: 4px 10px; }
  .badge-plain { flex-shrink: 0; color: #333; font-size: 12px; font-weight: 600; font-variant-numeric: tabular-nums; }
  .empty-center { position: absolute; left: 0; right: 0; top: 38px; bottom: 0; display: flex; align-items: center; justify-content: center; font-size: 15px; color: #777; }
  .more-foot { position: absolute; left: 0; right: 0; bottom: 4px; text-align: center; font-size: 12px; color: #555; }
  .pill-btn { position: absolute; border-radius: 10px; border: 1px solid #444; background: #f5f5f5; color: #000; font-size: 14px; font-weight: 700; display: flex; align-items: center; justify-content: center; }
  .pill-btn.active { background: #000; color: #fff; border-color: #000; }
  .pill-btn.disabled { background: #fcfcfc; color: #aaa; border-color: #ccc; }
  .bar-track { height: 10px; border-radius: 5px; background: #e1e1e1; border: 1px solid #999; overflow: hidden; margin-top: 4px; }
  .bar-fill { height: 100%; background: #000; border-radius: 5px; }
</style>
</head>
<body>
  <div class="canvas" style="${canvasStyle}">
    ${headerHtml}
    ${bodyHtml}
    ${navHtml}
  </div>
</body>
</html>`;

    const etag = createHash('sha1').update(html).digest('hex').slice(0, 16);
    let fullRefresh = false;
    if (etag !== this.lastEtag || this.forceFullNext) {
      this.partialCount += 1;
      if (this.forceFullNext || this.partialCount >= 15) {
        fullRefresh = true;
        this.partialCount = 0;
        this.forceFullNext = false;
      }
    }
    this.hitboxes = hits;
    this.lastEtag = etag;
    return { html, etag, fullRefresh, hitboxes: hits };
  }

  private renderConvRowHtml(
    item: KindleConversationItem,
    topPx: number,
    rowH: number,
    trailing: string,
    solid: boolean,
  ): string {
    const sub = [item.workspace, item.provider, item.model].filter(Boolean).join(' · ');
    return `
      <div class="row" style="top:${topPx}px;height:${rowH}px;">
        <div class="row-main">
          <div class="row-title">${esc(item.title)}</div>
          <div class="row-sub">${esc(sub)}</div>
        </div>
        ${trailing ? `<div class="${solid ? 'badge-solid' : 'badge-plain'}">${esc(trailing)}</div>` : ''}
      </div>`;
  }

  private renderHome(
    W: number,
    yTop: number,
    yBot: number,
    snap: KindleSnapshot,
    addHit: (x1: number, y1: number, x2: number, y2: number, action: string, payload?: string) => void,
  ): string {
    const pad = 12;
    const gap = 10;
    const y0 = yTop + 10;
    const kpiH = 74;
    const kpiW = Math.floor((W - pad * 2 - gap * 3) / 4);

    const kpis: Array<[string, string, boolean, string]> = [
      ['正在运行', String(snap.running.length), snap.running.length > 0, 'filter:running'],
      ['等待回复', String(snap.waiting.length), snap.waiting.length > 0, 'filter:waiting'],
      ['今日对话', String(snap.todayRows.length), false, 'nav:convs'],
      ['今日用量', formatTokens(snap.todayTokens), false, 'nav:usage'],
    ];

    const kpiHtml = kpis.map(([label, val, hl, action], i) => {
      const x1 = pad + i * (kpiW + gap);
      addHit(x1, y0, x1 + kpiW, y0 + kpiH, action);
      return `
        <div class="card ${hl ? 'active' : ''}" style="left:${x1}px;top:${y0}px;width:${kpiW}px;height:${kpiH}px;padding:10px;">
          <div class="kpi-label">${label}</div>
          <div class="kpi-val">${esc(val)}</div>
        </div>`;
    }).join('');

    const cardsTop = y0 + kpiH + gap;
    const availH = yBot - cardsTop - 10;
    const rowH = 50;

    const renderStatusCard = (
      x1: number,
      cy1: number,
      cw: number,
      ch: number,
      title: string,
      items: KindleConversationItem[],
      emptyMsg: string,
      isRunning: boolean,
    ) => {
      const maxRows = Math.max(1, Math.floor((ch - 46) / rowH));
      const shown = items.slice(0, maxRows);
      let inner = '';
      if (shown.length > 0) {
        inner = shown.map((item, idx) => {
          const rTop = 40 + idx * rowH;
          addHit(x1, cy1 + rTop, x1 + cw, cy1 + rTop + rowH, 'detail', item.id);
          const badge = isRunning ? `● ${formatRelTime(item.updatedAt, snap.now.getTime())}` : item.statusLabel;
          return this.renderConvRowHtml(item, rTop, rowH, badge, true);
        }).join('');
        if (items.length > maxRows) {
          inner += `<div class="more-foot">还有 ${items.length - maxRows} 条，点击「对话」查看全部</div>`;
        }
      } else {
        inner = `<div class="empty-center">${emptyMsg}</div>`;
      }
      return `
        <div class="card ${items.length > 0 ? 'active' : ''}" style="left:${x1}px;top:${cy1}px;width:${cw}px;height:${ch}px;">
          <div class="sec-head">
            <span class="sec-title">${title}</span>
            ${items.length > 0 ? `<span class="sec-cnt">${items.length}</span>` : ''}
          </div>
          ${inner}
        </div>`;
    };

    if (this.landscape) {
      const colW = Math.floor((W - pad * 2 - gap) / 2);
      const rightW = W - pad * 2 - gap - colW;
      return kpiHtml
        + renderStatusCard(pad, cardsTop, colW, availH, '正在运行', snap.running, '当前没有正在运行的对话', true)
        + renderStatusCard(pad + colW + gap, cardsTop, rightW, availH, '等待回复', snap.waiting, '暂无等待授权或未读对话', false);
    }

    const runH = Math.floor((availH - gap) / 2);
    const waitH = availH - runH - gap;
    const cardW = W - pad * 2;
    return kpiHtml
      + renderStatusCard(pad, cardsTop, cardW, runH, '正在运行', snap.running, '当前没有正在运行的对话', true)
      + renderStatusCard(pad, cardsTop + runH + gap, cardW, waitH, '等待回复', snap.waiting, '暂无等待授权或未读对话', false);
  }

  private renderConvs(
    W: number,
    yTop: number,
    yBot: number,
    snap: KindleSnapshot,
    addHit: (x1: number, y1: number, x2: number, y2: number, action: string, payload?: string) => void,
  ): string {
    const pad = 12;
    const y0 = yTop + 10;
    const filters: Array<['all' | 'running' | 'waiting', string, number]> = [
      ['all', `全部 (${snap.allRows.length})`, 112],
      ['running', `运行中 (${snap.running.length})`, 116],
      ['waiting', `等待 (${snap.waiting.length})`, 108],
    ];
    let fx = pad;
    const filterHtml = filters.map(([key, label, bw]) => {
      addHit(fx, y0, fx + bw, y0 + 34, `filter:${key}`);
      const html = `<div class="pill-btn ${this.convFilter === key ? 'active' : ''}" style="left:${fx}px;top:${y0}px;width:${bw}px;height:34px;">${label}</div>`;
      fx += bw + 8;
      return html;
    }).join('');

    const items = this.convFilter === 'running' ? snap.running : this.convFilter === 'waiting' ? snap.waiting : snap.allRows;
    const listTop = y0 + 44;
    const pagerH = 44;
    const listH = yBot - listTop - pagerH - 10;
    const rowH = 52;
    const perPage = Math.max(1, Math.floor((listH - 12) / rowH));
    const totalPages = Math.max(1, Math.ceil(items.length / perPage));
    this.page = Math.max(0, Math.min(this.page, totalPages - 1));
    const pageItems = items.slice(this.page * perPage, (this.page + 1) * perPage);

    const rowsHtml = pageItems.length > 0
      ? pageItems.map((item, idx) => {
        const rTop = 6 + idx * rowH;
        addHit(pad, listTop + rTop, W - pad, listTop + rTop + rowH, 'detail', item.id);
        const isAlert = item.statusKind === 'running' || item.statusKind === 'waiting';
        const trail = isAlert ? item.statusLabel : formatRelTime(item.updatedAt, snap.now.getTime());
        return this.renderConvRowHtml(item, rTop, rowH, trail, isAlert);
      }).join('')
      : '<div class="empty-center" style="top:0;">没有符合条件的对话</div>';

    const py = listTop + listH + 8;
    addHit(pad, py, pad + 110, py + 34, 'page:-1');
    addHit(W - pad - 110, py, W - pad, py + 34, 'page:+1');

    return filterHtml
      + `<div class="card" style="left:${pad}px;top:${listTop}px;width:${W - pad * 2}px;height:${listH}px;">${rowsHtml}</div>`
      + `<div class="pill-btn ${this.page > 0 ? '' : 'disabled'}" style="left:${pad}px;top:${py}px;width:110px;height:34px;">◀ 上一页</div>`
      + `<div style="position:absolute;left:0;right:0;top:${py + 8}px;text-align:center;font-size:14px;font-weight:700;color:#444;pointer-events:none;">第 ${this.page + 1} / ${totalPages} 页</div>`
      + `<div class="pill-btn ${this.page < totalPages - 1 ? '' : 'disabled'}" style="left:${W - pad - 110}px;top:${py}px;width:110px;height:34px;">下一页 ▶</div>`;
  }

  private renderUsage(
    W: number,
    yTop: number,
    yBot: number,
    snap: KindleSnapshot,
    addHit: (x1: number, y1: number, x2: number, y2: number, action: string, payload?: string) => void,
  ): string {
    const pad = 12;
    const gap = 12;
    const y0 = yTop + 10;
    const availH = yBot - y0 - 10;
    const chartH = Math.floor(availH * 0.52);
    const cardW = W - pad * 2;

    const dayLbl = snap.dayOffset === 0
      ? '今天'
      : `${String(snap.pickedDate.getMonth() + 1).padStart(2, '0')}/${String(snap.pickedDate.getDate()).padStart(2, '0')}`;
    const nextX1 = W - pad - 14 - 34;
    const prevX1 = nextX1 - 66 - 34;
    addHit(prevX1, y0 + 14, prevX1 + 34, y0 + 46, 'day:-1');
    addHit(nextX1, y0 + 14, nextX1 + 34, y0 + 46, 'day:+1');

    const peak = Math.max(1, ...snap.hourly);
    const barsHtml = snap.hourly.map((v) => {
      const pct = v > 0 ? Math.max(3, Math.round((v / peak) * 100)) : 0;
      return `<div style="flex:1;height:100%;display:flex;align-items:flex-end;padding:0 2px;"><div style="width:100%;height:${pct > 0 ? `${pct}%` : '2px'};background:${pct > 0 ? '#000' : '#ccc'};"></div></div>`;
    }).join('');

    const y2 = y0 + chartH + gap;
    const shH = yBot - y2 - 10;
    addHit(pad + 14, y2 + 12, pad + 104, y2 + 40, 'share:agent');
    addHit(pad + 112, y2 + 12, pad + 190, y2 + 40, 'share:model');

    const shares = this.shareMode === 'agent' ? snap.agentShares : snap.modelShares;
    const total = shares.reduce((acc, [, v]) => acc + v, 0) || 1;
    const maxItems = Math.max(1, Math.floor((shH - 60) / 42));
    const sharesHtml = shares.length > 0
      ? shares.slice(0, maxItems).map(([name, val]) => {
        const pct = (val * 100) / total;
        const widthPct = Math.max(2, Math.round(pct));
        return `
          <div style="margin-bottom:10px;">
            <div style="display:flex;justify-content:space-between;font-size:14px;">
              <strong style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:65%;">${esc(name)}</strong>
              <span style="color:#333;font-size:13px;font-variant-numeric:tabular-nums;">${esc(formatTokens(val))} (${Math.round(pct)}%)</span>
            </div>
            <div class="bar-track"><div class="bar-fill" style="width:${widthPct}%;"></div></div>
          </div>`;
      }).join('')
      : '<div style="color:#777;font-size:14px;padding-top:16px;">该日期暂无 Token 用量记录</div>';

    return `
      <div class="card" style="left:${pad}px;top:${y0}px;width:${cardW}px;height:${chartH}px;padding:12px 16px;">
        <div style="font-size:15px;font-weight:700;color:#444;">分时用量</div>
        <div style="font-size:26px;font-weight:700;margin-top:2px;">${esc(formatTokens(snap.pickedTokens))}</div>
        <div style="position:absolute;left:16px;right:16px;top:76px;bottom:30px;border-bottom:1px solid #555;display:flex;align-items:flex-end;">${barsHtml}</div>
        <div style="position:absolute;left:16px;right:16px;bottom:8px;display:flex;justify-content:space-between;font-size:12px;color:#555;">
          <span>00:00</span><span>06:00</span><span>12:00</span><span>18:00</span><span>23:00</span>
        </div>
      </div>
      <div class="pill-btn" style="left:${prevX1}px;top:${y0 + 14}px;width:34px;height:32px;">◀</div>
      <div style="position:absolute;left:${prevX1 + 34}px;top:${y0 + 20}px;width:66px;text-align:center;font-size:14px;font-weight:700;">${esc(dayLbl)}</div>
      <div class="pill-btn ${snap.dayOffset < 0 ? '' : 'disabled'}" style="left:${nextX1}px;top:${y0 + 14}px;width:34px;height:32px;">▶</div>
      <div class="card" style="left:${pad}px;top:${y2}px;width:${cardW}px;height:${shH}px;">
        <div style="position:absolute;right:16px;top:18px;font-size:12px;color:#666;font-weight:700;">TOKEN 占比</div>
        <div style="position:absolute;left:16px;right:16px;top:52px;">${sharesHtml}</div>
      </div>
      <div class="pill-btn ${this.shareMode === 'agent' ? 'active' : ''}" style="left:${pad + 14}px;top:${y2 + 12}px;width:90px;height:28px;font-size:13px;">按 Agent</div>
      <div class="pill-btn ${this.shareMode === 'model' ? 'active' : ''}" style="left:${pad + 112}px;top:${y2 + 12}px;width:78px;height:28px;font-size:13px;">按模型</div>`;
  }

  private renderTasks(
    W: number,
    yTop: number,
    yBot: number,
    snap: KindleSnapshot,
    refreshIntervalSec: number,
    addHit: (x1: number, y1: number, x2: number, y2: number, action: string, payload?: string) => void,
  ): string {
    const pad = 12;
    const y0 = yTop + 10;
    const sysH = 140;
    const cardW = W - pad * 2;
    const procNames = snap.procs.map((p) => p.program || '?').join(', ') || '无常驻进程';

    // Refresh interval selector row inside status card (5s / 10s / 30s / 60s / 120s / 180s)
    const pillTop = y0 + 96;
    const pillH = 30;
    const labelW = 76;
    const pillGap = 6;
    const pillsStartX = pad + 16 + labelW;
    const pillAreaW = W - pad - 16 - pillsStartX;
    const pillW = Math.floor((pillAreaW - pillGap * (REFRESH_INTERVAL_OPTIONS.length - 1)) / REFRESH_INTERVAL_OPTIONS.length);
    const pillsHtml = REFRESH_INTERVAL_OPTIONS.map((sec, idx) => {
      const px = pillsStartX + idx * (pillW + pillGap);
      addHit(px, pillTop, px + pillW, pillTop + pillH, `interval:${sec}`);
      const active = refreshIntervalSec === sec;
      return `<div class="pill-btn ${active ? 'active' : ''}" style="left:${px}px;top:${pillTop}px;width:${pillW}px;height:${pillH}px;font-size:12px;">${sec}s</div>`;
    }).join('');

    const remY = y0 + sysH + 12;
    const remH = yBot - remY - 10;
    const maxRows = Math.max(1, Math.floor((remH - 50) / 48));

    const tasksHtml = snap.openTasks.length > 0
      ? snap.openTasks.slice(0, maxRows).map((task, idx) => `
          <div style="padding:8px 16px;${idx > 0 ? 'border-top:1px solid #d7d7d7;' : ''}display:flex;align-items:center;gap:12px;">
            <div style="width:16px;height:16px;border:2px solid #000;flex-shrink:0;"></div>
            <div style="min-width:0;flex:1;">
              <div class="row-title">${esc(task.title)}</div>
              <div class="row-sub">${esc(`${task.workspace} · ${task.status}`)}</div>
            </div>
          </div>`).join('')
      : `<div class="empty-center">全部看板任务已完成（共完成 ${snap.doneTasksCount} 项）</div>`;

    return `
      <div class="card" style="left:${pad}px;top:${y0}px;width:${cardW}px;height:${sysH}px;padding:12px 16px;">
        <div class="sec-title" style="margin-bottom:6px;">运行环境与状态</div>
        <div style="font-size:13px;color:#222;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">
          后端: ${snap.backendOk ? `在线 (${snap.backendMs}ms)` : '离线'} · 活跃进程: ${snap.procs.length} (${esc(procNames)})
        </div>
        <div style="font-size:13px;color:#555;margin-top:4px;">
          宿主机负载: ${snap.load1.toFixed(2)} · 已完成任务: ${snap.doneTasksCount} · 活跃对话总数: ${snap.allRows.length}
        </div>
        <div style="font-size:13px;font-weight:700;color:#222;margin-top:15px;">刷新间隔</div>
      </div>
      ${pillsHtml}
      <div class="card" style="left:${pad}px;top:${remY}px;width:${cardW}px;height:${remH}px;">
        <div class="sec-head">
          <span class="sec-title">看板待办</span>
          ${snap.openTasks.length > 0 ? `<span class="sec-cnt">${snap.openTasks.length}</span>` : ''}
        </div>
        ${tasksHtml}
      </div>`;
  }

  private renderDetail(
    W: number,
    yTop: number,
    yBot: number,
    snap: KindleSnapshot,
    addHit: (x1: number, y1: number, x2: number, y2: number, action: string, payload?: string) => void,
  ): string {
    const pad = 14;
    const y0 = yTop + 12;
    addHit(pad, y0, pad + 108, y0 + 36, 'close_detail');
    const item = snap.allRows.find((c) => c.id === this.detailId);
    const backBtn = `<div class="pill-btn active" style="left:${pad}px;top:${y0}px;width:108px;height:36px;">← 返回</div>`;
    if (!item) {
      return `${backBtn}<div style="position:absolute;left:${pad}px;top:${y0 + 60}px;font-size:16px;color:#444;">该对话已不存在或已归档。</div>`;
    }

    const isAlert = item.statusKind === 'running' || item.statusKind === 'waiting';
    const cardTop = y0 + 50;
    const cardH = yBot - cardTop - 10;
    const meta: Array<[string, string]> = [
      ['工作区', item.workspacePath ? `${item.workspace} (${item.workspacePath})` : item.workspace],
      ['Agent / 模型', `${item.provider} · ${item.model || '默认模型'}`],
      ['最后更新', `${formatClock(item.updatedAt)} (${formatRelTime(item.updatedAt, snap.now.getTime())})`],
      ['今日统计', `${item.todayTurns} 轮 · ${formatTokens(item.todayTokens)} tokens`],
      ['累计统计', `${item.totalTurns} 轮 · ${formatTokens(item.totalTokens)} tokens`],
    ];
    if (item.goalObjective) meta.push(['目标', item.goalObjective]);

    const metaHtml = meta.map(([k, v]) => `
      <div style="display:flex;gap:12px;margin-bottom:10px;font-size:14px;">
        <span style="width:94px;flex-shrink:0;font-weight:700;color:#555;">${k}</span>
        <span style="flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:#000;">${esc(v)}</span>
      </div>`).join('');

    return `
      ${backBtn}
      <div style="position:absolute;right:${pad}px;top:${y0}px;height:36px;padding:0 14px;border-radius:10px;border:1px solid #333;background:${isAlert ? '#000' : '#eee'};color:${isAlert ? '#fff' : '#000'};font-size:14px;font-weight:700;display:flex;align-items:center;">
        ${esc(item.statusLabel)}
      </div>
      <div class="card active" style="left:${pad}px;top:${cardTop}px;width:${W - pad * 2}px;height:${cardH}px;padding:18px;">
        <div style="font-size:20px;font-weight:700;line-height:1.35;margin-bottom:14px;word-break:break-word;display:-webkit-box;-webkit-line-clamp:3;-webkit-box-orient:vertical;overflow:hidden;">
          ${esc(item.title)}
        </div>
        <div style="border-top:1px solid #ccc;padding-top:14px;">${metaHtml}</div>
        ${item.preview ? `<div style="border-top:1px solid #ddd;margin-top:8px;padding-top:12px;"><div style="font-size:13px;font-weight:700;color:#555;margin-bottom:6px;">最新摘要</div><div style="font-size:14px;line-height:1.45;color:#222;word-break:break-word;">${esc(item.preview.slice(0, 320))}</div></div>` : ''}
      </div>`;
  }
}
