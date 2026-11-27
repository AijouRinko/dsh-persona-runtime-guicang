// 归藏 · 浏览器半边。
//
// 设置页里挂一个「归藏」分区。左列五个一级项，右列内容。
// 五个项分别是概览、人设、潮信、节气、日记。
//
// 注册 id 必须是完整包名 @local/dsh-guizang。写成短名会让 web boot 整批失败，
// 整批失败，页面直接起不来。
//
// 后端契约。基址 /guizang/api，成功回 { ok: true, data }，失败回
// { ok: false, error: { code, message } }。同源 cookie，请求体一律 JSON。
// 端点清单在 ENDPOINTS 里，界面按分区把待接的列出来，接上一条就少一条。
//
// 样式前缀 gz-，配色只走 --dsw-alias-* 语义 token，不写死色值、不留浅色兜底。
// 兜底会把 token 名拼错这件事藏起来，暗色主题下就成了白底浅字。
//
// 本文件是唯一前端出口，不 cross-import 别的插件，也不引第三方 UI 库。
// 组件全部用 React.createElement 手写，没有构建步骤，改完重启即可。

if (globalThis.__dshGuizangLoaded !== true) {
  globalThis.__dshGuizangLoaded = true

  window.__ModuleLoader__.load({
    id: '@local/dsh-guizang',
    factory: (require) => {
      const module = { exports: {} }
      const exports = module.exports
      Object.defineProperty(exports, Symbol.toStringTag, { value: 'Module' })

      const React = require('react')
      const h = React.createElement
      const { useCallback, useEffect, useRef, useState } = React

      // ── 常量 ────────────────────────────────────────────────

      const API_ROOT = '/guizang/api'
      const STYLE_ID = 'gz-style'
      const RANGE_TEXT = '负一百到一百，初始五十，九档'
      /** 九档表。字段依次是最小值、最大值、正名、旧名。 */
      const AFFECTION_LEVELS = [
        [100, 100, '超越', '超越'],
        [80, 99, '自我实现', '自我实现'],
        [50, 79, '审美', '和善'],
        [30, 49, '认知', '认知'],
        [0, 29, '尊重', '尊重'],
        [-30, -1, '归属与爱', '归属与爱'],
        [-50, -31, '安全', '安全'],
        [-99, -51, '生理', '生理'],
        [-100, -100, '落空', '落空'],
      ]
      /** 心情来源的短标签。界面上不用「自动」这个词。 */
      const MOOD_SOURCE = {
        auto: '每日一轮',
        pin: '固定',
        override: '按日指定',
        manual: '手动',
      }
      /** 心情来源的一句人话。 */
      const MOOD_SOURCE_HINT = {
        auto: '每天按词池推一轮，同一天不会变',
        pin: '固定中，会一直盖过每日推演，直到取消固定',
        override: '这一天被按日指定盖住了',
        manual: '手动指定',
      }

      /** 左列导航。顺序与需求清单 4.6 节一致。 */
      const NAV = [
        ['overview', '概览'],
        ['persona', '人设'],
        ['memory', '记忆'],
        ['mood', '心情'],
        ['diary', '日记'],
      ]

      /**
       * 后端端点清单。界面按 group 列出来，同时是自检依据。
       * wired 表示前端真的调它。ui 为 false 的只登记，界面不展示。
       */
      const ENDPOINTS = [
        { group: 'overview', method: 'GET', path: '/overview', use: '一次拉齐五块状态', wired: true },

        { group: 'persona', method: 'GET', path: '/persona/status', use: '当前人设、列表元数据、三档范围、工作区、两个路径', wired: true },
        { group: 'persona', method: 'GET', path: '/persona/text?id=', use: '按需取单条正文', wired: true },
        { group: 'persona', method: 'GET', path: '/persona/suffix', use: '读全局后缀原文', wired: true },
        { group: 'persona', method: 'POST', path: '/persona/mutate', use: '十一个动作，见人设页动作表', wired: true },

        { group: 'memory', method: 'GET', path: '/affection', use: '好感数值、档位、历史', wired: true },
        { group: 'memory', method: 'POST', path: '/affection', use: '手动调整，传 delta 与 reason', wired: true },
        { group: 'memory', method: 'GET', path: '/memory/stats', use: '概览数字与分布', wired: true },
        { group: 'memory', method: 'GET', path: '/cards', use: '检索与筛选，游标分页', wired: true },
        { group: 'memory', method: 'GET', path: '/cards/{id}', use: '单卡详情，带修订与复习', wired: true },
        { group: 'memory', method: 'PATCH', path: '/cards/{id}', use: '改分线等字段', wired: true },
        { group: 'memory', method: 'POST', path: '/cards/{id}/archive', use: '归档一张卡', wired: true },
        { group: 'memory', method: 'POST', path: '/cards/{id}/restore', use: '从归档或回收站恢复', wired: true },
        { group: 'memory', method: 'POST', path: '/cards/{id}/trash', use: '放进回收站', wired: true },
        { group: 'memory', method: 'DELETE', path: '/cards/{id}?confirm=1', use: '彻底删除', wired: true },
        { group: 'memory', method: 'POST', path: '/cards/{id}/review', use: '五种复习反馈', wired: true },
        { group: 'memory', method: 'GET', path: '/windows', use: '事件窗列表', wired: true },
        { group: 'memory', method: 'PATCH', path: '/memory/windows/{id}', use: '改事件窗的标签与起止', wired: true },
        { group: 'memory', method: 'POST', path: '/memory/windows/{id}/close', use: '关窗', wired: true },
        { group: 'memory', method: 'POST', path: '/memory/windows/{id}/cancel', use: '取消这个窗口', wired: true },
        { group: 'memory', method: 'GET', path: '/memory/timeline', use: '时间轴，按天分组', wired: true },
        { group: 'memory', method: 'GET', path: '/memory/conflicts', use: '矛盾候选对', wired: true },
        { group: 'memory', method: 'GET', path: '/memory/logs', use: '操作日志', wired: true },
        { group: 'memory', method: 'GET', path: '/memory/export', use: '导出整库', wired: true },
        { group: 'memory', method: 'POST', path: '/memory/import', use: '导入整库', wired: true },
        { group: 'memory', method: 'GET', path: '/settings', use: '十六个面板参数', wired: true },
        { group: 'memory', method: 'PATCH', path: '/settings', use: '保存面板参数', wired: true },

        { group: 'mood', method: 'GET', path: '/mood/today', use: '今日主调副调占比来源，另带固定与按日覆盖', wired: true },
        { group: 'mood', method: 'GET', path: '/mood/pool', use: '四十六词与两个坐标', wired: true },
        { group: 'mood', method: 'GET', path: '/mood/forecast?days=7', use: '七日只读推演', wired: true },
        { group: 'mood', method: 'POST', path: '/mood/pin', use: '固定一个词，传 null 取消', wired: true },
        { group: 'mood', method: 'POST', path: '/mood/days', use: '按日期指定，key 传 null 删除', wired: true },
        { group: 'mood', method: 'POST', path: '/mood/reset', use: '清空覆盖，回到每日一轮', wired: true },

        { group: 'diary', method: 'GET', path: '/diary/tree', use: '按人设与月份的目录清单，界面不展示', wired: true, ui: false },
        { group: 'diary', method: 'GET', path: '/diary/month', use: '单月正文，界面不展示', wired: true, ui: false },
        { group: 'diary', method: 'GET', path: '/diary/search', use: '全文搜索，界面不展示', wired: true, ui: false },
        { group: 'diary', method: 'POST', path: '/diary/append', use: '追加一条，界面不展示', wired: true, ui: false },
        { group: 'diary', method: 'PATCH', path: '/diary/line', use: '按行改正文，界面不展示', wired: true, ui: false },
        { group: 'diary', method: 'GET', path: '/diary/rule', use: '日记规则原文', wired: true },
        { group: 'diary', method: 'PUT', path: '/diary/rule', use: '保存规则，先留备份', wired: true },
      ]

      // ── 请求层 ──────────────────────────────────────────────

      function apiUrl(path, query) {
        const url = new URL(API_ROOT + path, document.baseURI)
        if (query !== undefined && query !== null) {
          for (const key of Object.keys(query)) {
            const value = query[key]
            if (value === undefined || value === null || value === '') continue
            url.searchParams.set(key, String(value))
          }
        }
        return url
      }

      /** 一句话说清这类错误意味着什么，别把 HTTP 数字直接甩给用户。 */
      function explain(error) {
        if (error === null || error === undefined) return '未知错误'
        if (error.code === 'NETWORK') return '接口连不上，后端可能还没起，也可能不在同一个源上'
        if (error.code === 'BAD_RESPONSE') return '这个端点还没实现，拿回来的不是 JSON'
        if (error.code === 'HTTP_404') return '端点还没实现'
        if (error.code === 'HTTP_403') return '跨站被挡了，页面和接口要同源'
        if (error.code === 'HTTP_500') return '后端内部报错'
        return error.message || String(error)
      }

      async function request(path, options = {}) {
        const init = {
          method: options.method || 'GET',
          credentials: 'same-origin',
          headers: {},
        }
        if (options.body !== undefined) {
          init.headers['Content-Type'] = 'application/json; charset=utf-8'
          init.body = JSON.stringify(options.body)
        }
        let response
        try {
          response = await fetch(apiUrl(path, options.query), init)
        } catch {
          const error = new Error('接口连不上')
          error.code = 'NETWORK'
          throw error
        }
        let payload = null
        try {
          payload = await response.json()
        } catch {
          payload = null
        }
        if (payload === null) {
          const error = new Error('返回的不是 JSON')
          error.code = 'BAD_RESPONSE'
          error.status = response.status
          throw error
        }
        if (payload.ok === false) {
          const detail = payload.error || {}
          const error = new Error(detail.message || '请求失败')
          error.code = detail.code || 'ERROR'
          error.status = response.status
          throw error
        }
        if (!response.ok) {
          const error = new Error('请求失败')
          error.code = 'HTTP_' + response.status
          error.status = response.status
          throw error
        }
        return payload.data
      }

      const api = {
        overview: () => request('/overview'),

        personaStatus: (query) => request('/persona/status', { query }),
        personaText: (id) => request('/persona/text', { query: { id } }),
        personaSuffix: () => request('/persona/suffix'),
        personaMutate: (body) => request('/persona/mutate', { method: 'POST', body }),

        affection: () => request('/affection'),
        affectionAdjust: (body) => request('/affection', { method: 'POST', body }),
        memoryStats: () => request('/memory/stats'),
        memoryCards: (query) => request('/cards', { query }),
        memoryCard: (id) => request('/cards/' + id),
        memoryUpdate: (id, body) => request('/cards/' + id, { method: 'PATCH', body }),
        memoryArchive: (id, reason) => request('/cards/' + id + '/archive', { method: 'POST', body: { reason: reason || '' } }),
        memoryRestore: (id) => request('/cards/' + id + '/restore', { method: 'POST', body: {} }),
        memoryTrash: (id) => request('/cards/' + id + '/trash', { method: 'POST', body: {} }),
        memoryRemove: (id) => request('/cards/' + id, { method: 'DELETE', query: { confirm: 1 } }),
        memoryReview: (id, body) => request('/cards/' + id + '/review', { method: 'POST', body }),
        memoryWindows: (query) => request('/windows', { query }),
        memoryWindowUpdate: (id, body) => request('/memory/windows/' + id, { method: 'PATCH', body }),
        memoryWindowClose: (id) => request('/memory/windows/' + id + '/close', { method: 'POST', body: {} }),
        memoryWindowCancel: (id, reason) => request('/memory/windows/' + id + '/cancel', { method: 'POST', body: { reason: reason || '' } }),
        memoryTimeline: (query) => request('/memory/timeline', { query }),
        memoryConflicts: (query) => request('/memory/conflicts', { query }),
        memoryLogs: (query) => request('/memory/logs', { query }),
        memoryExport: () => request('/memory/export'),
        memoryImport: (body) => request('/memory/import', { method: 'POST', body }),
        settings: () => request('/settings'),
        saveSettings: (body) => request('/settings', { method: 'PATCH', body }),

        moodToday: () => request('/mood/today'),
        moodPool: (query) => request('/mood/pool', { query }),
        moodForecast: (days) => request('/mood/forecast', { query: { days } }),
        moodPin: (body) => request('/mood/pin', { method: 'POST', body }),
        moodDays: (body) => request('/mood/days', { method: 'POST', body }),
        moodReset: () => request('/mood/reset', { method: 'POST', body: {} }),

        diaryTree: () => request('/diary/tree'),
        diaryMonth: (query) => request('/diary/month', { query }),
        diarySearch: (query) => request('/diary/search', { query }),
        diaryAppend: (body) => request('/diary/append', { method: 'POST', body }),
        diaryLine: (body) => request('/diary/line', { method: 'PATCH', body }),
        diaryRule: () => request('/diary/rule'),
        diarySaveRule: (body) => request('/diary/rule', { method: 'PUT', body }),
      }

      // ── 格式化 ──────────────────────────────────────────────

      function pad(value) {
        return String(value).padStart(2, '0')
      }

      /** 秒级时间戳与 ISO 串都接，空值给破折号。 */
      function formatTime(value) {
        if (value === undefined || value === null || value === '') return '—'
        const date = typeof value === 'number' ? new Date(value * 1000) : new Date(value)
        if (Number.isNaN(date.getTime())) return '—'
        return (
          date.getFullYear() +
          '-' +
          pad(date.getMonth() + 1) +
          '-' +
          pad(date.getDate()) +
          ' ' +
          pad(date.getHours()) +
          ':' +
          pad(date.getMinutes())
        )
      }

      function text(value, fallback) {
        if (value === undefined || value === null || value === '') return fallback === undefined ? '—' : fallback
        return String(value)
      }

      function count(value) {
        const number = Number(value)
        return Number.isFinite(number) ? String(number) : '—'
      }

      /** 按数值在本地九档表里查一行，查不到给 null。 */
      function levelRowOf(value) {
        const number = Number(value)
        if (!Number.isFinite(number)) return null
        for (const row of AFFECTION_LEVELS) {
          if (number >= row[0] && number <= row[1]) {
            return { min: row[0], max: row[1], name: row[2], legacy: row[3], maslow: row[2] }
          }
        }
        return null
      }

      /** 按九档表换算档位名，界面拿不到 levels 时的兜底。 */
      function levelOf(value) {
        const row = levelRowOf(value)
        return row === null ? '—' : row.name
      }

      /**
       * 两个名字拼一行。旧名放前，马斯洛层放后，与后端提示词一致。
       * 两个名字相同（大部分档位都这样）就只留一个。
       */
      function levelLabel(name, legacy) {
        const main = String(name === undefined || name === null ? '' : name)
        const old = String(legacy === undefined || legacy === null ? '' : legacy)
        if (main === '') return old
        if (old === '' || old === main) return main
        return old + ' · ' + main
      }

      /** 后端只给一个名字时，用它反查另一个名字。 */
      function levelLabelOf(name, value) {
        const target = String(name === undefined || name === null ? '' : name)
        const byName = AFFECTION_LEVELS.find((row) => row[2] === target)
        const byLegacy = AFFECTION_LEVELS.find((row) => row[3] === target)
        const row = byName !== undefined ? byName : byLegacy
        if (row !== undefined) return levelLabel(row[2], row[3])
        const local = levelRowOf(value)
        if (local !== null) return levelLabel(local.name, local.legacy)
        return target === '' ? '—' : target
      }

      /** 按数值在 levels 数组里找当前档，找不到就退回本地表。 */
      function currentLevelOf(levels, value) {
        const list = Array.isArray(levels) ? levels : []
        const number = Number(value)
        const hit = list.find((row) => {
          const min = Number(row.min)
          const max = Number(row.max)
          return Number.isFinite(min) && Number.isFinite(max) && number >= min && number <= max
        })
        if (hit !== undefined) {
          return {
            min: Number(hit.min),
            max: Number(hit.max),
            name: String(hit.name === undefined || hit.name === null ? '' : hit.name),
            legacy: String(hit.legacy === undefined || hit.legacy === null ? '' : hit.legacy),
            maslow: String(hit.maslow === undefined || hit.maslow === null ? '' : hit.maslow),
          }
        }
        return levelRowOf(value)
      }

      function moodName(mood) {
        if (mood === null || mood === undefined) return ''
        if (typeof mood === 'string') return mood
        return mood.name || mood.key || ''
      }

      function sourceText(source) {
        return MOOD_SOURCE[source] || text(source)
      }

      // ── 钩子 ────────────────────────────────────────────────

      /** 载入中、数据、错误、重载四件套。key 变了就重新取。 */
      function useAsync(loader, key) {
        const [state, setState] = useState({ data: null, loading: true, error: null })
        const [version, setVersion] = useState(0)
        const loaderRef = useRef(loader)
        loaderRef.current = loader
        useEffect(() => {
          let alive = true
          setState((prev) => ({ data: prev.data, loading: true, error: null }))
          Promise.resolve()
            .then(() => loaderRef.current())
            .then(
              (data) => {
                if (alive) setState({ data, loading: false, error: null })
              },
              (error) => {
                if (alive) setState({ data: null, loading: false, error })
              },
            )
          return () => {
            alive = false
          }
        }, [key, version])
        return Object.assign({}, state, {
          reload: () => setVersion((value) => value + 1),
        })
      }

      // ── 小组件 ──────────────────────────────────────────────

      function Banner({ tone, children }) {
        const cls = 'gz-banner' + (tone === 'warn' ? ' gz-banner-warn' : tone === 'error' ? ' gz-banner-error' : '')
        return h('div', { className: cls, role: 'status' }, children)
      }

      function Empty({ title, note }) {
        return h(
          'div',
          { className: 'gz-empty' },
          h('p', { className: 'gz-empty-title' }, title),
          note ? h('p', { className: 'gz-empty-note' }, note) : null,
        )
      }

      function Loading({ label }) {
        return h('p', { className: 'gz-loading' }, label || '载入中')
      }

      function KV({ label, children }) {
        return h(
          'div',
          { className: 'gz-kv' },
          h('span', { className: 'gz-kv-key' }, label),
          h('span', { className: 'gz-kv-val' }, children),
        )
      }

      function Badge({ tone, children }) {
        const cls = 'gz-badge' + (tone ? ' gz-badge-' + tone : '')
        return h('span', { className: cls }, children)
      }

      /** 数字卡。给了 onClick 就渲染成按钮，可以跳分区。 */
      function Stat({ label, value, unit, note, onClick, title }) {
        const clickable = typeof onClick === 'function'
        const props = {
          className: clickable ? 'gz-stat is-link' : 'gz-stat',
          title,
        }
        if (clickable) {
          props.type = 'button'
          props.onClick = onClick
        }
        return h(
          clickable ? 'button' : 'div',
          props,
          h('span', { className: 'gz-stat-label' }, label),
          h('span', { className: 'gz-stat-line' }, h('strong', { className: 'gz-stat-value' }, text(value)), unit ? h('span', { className: 'gz-stat-unit' }, unit) : null),
          note ? h('span', { className: 'gz-stat-note' }, note) : null,
        )
      }

      /** 分区根容器，带标题与一句说明。tone 决定这一区的强调色，subtitle 是标题下面那行副标。 */
      function Pane({ title, subtitle, note, action, tone, children }) {
        const cls = 'gz-pane' + (tone ? ' gz-tone-' + tone : '')
        return h(
          'section',
          { className: cls },
          h(
            'header',
            { className: 'gz-pane-head' },
            h(
              'div',
              { className: 'gz-pane-heading' },
              h('span', { className: 'gz-pane-mark', 'aria-hidden': 'true' }),
              h(
                'div',
                { className: 'gz-pane-titles' },
                h('h3', { className: 'gz-pane-title' }, title),
                subtitle ? h('p', { className: 'gz-pane-subtitle' }, subtitle) : null,
              ),
            ),
            h('div', { className: 'gz-pane-headside' }, note ? h('p', { className: 'gz-pane-note' }, note) : null, action || null),
          ),
          children,
        )
      }

      /** 分区内的卡片，可以带右上角动作。 */
      function Card({ title, note, action, children }) {
        return h(
          'div',
          { className: 'gz-card' },
          title
            ? h(
                'div',
                { className: 'gz-card-head' },
                h('div', null, h('h4', { className: 'gz-card-title' }, title), note ? h('p', { className: 'gz-card-note' }, note) : null),
                action || null,
              )
            : null,
          children,
        )
      }

      function Button({ children, onClick, disabled, tone, title, type }) {
        const cls = 'gz-btn' + (tone ? ' gz-btn-' + tone : '')
        return h('button', { type: type || 'button', className: cls, onClick, disabled, title }, children)
      }

      /** 本区用到的接口清单。日记正文那几条界面不展示，标了 ui: false。 */
      function EndpointTable({ group }) {
        const rows = ENDPOINTS.filter((item) => item.group === group && item.ui !== false)
        if (rows.length === 0) return null
        return h(
          'details',
          { className: 'gz-endpoints' },
          h('summary', { className: 'gz-endpoints-summary' }, '本区要用的接口 ' + rows.length + ' 条'),
          h(
            'ul',
            { className: 'gz-endpoint-list' },
            rows.map((item) =>
              h(
                'li',
                { key: item.method + item.path, className: 'gz-endpoint' },
                h('span', { className: 'gz-endpoint-method' }, item.method),
                h('code', { className: 'gz-endpoint-path' }, API_ROOT + item.path),
                h('span', { className: 'gz-endpoint-use' }, item.use),
                h('span', { className: 'gz-endpoint-state' }, item.wired ? '已接' : '待接'),
              ),
            ),
          ),
        )
      }

      /** 请求失败时的统一回话，顺带说清下一步该做什么。 */
      function Failure({ error, onRetry }) {
        return h(
          'div',
          { className: 'gz-failure' },
          h(Banner, { tone: 'warn' }, explain(error)),
          onRetry
            ? h(
                'div',
                { className: 'gz-failure-foot' },
                h(Button, { onClick: onRetry }, '再试一次'),
              )
            : null,
        )
      }

      // ── 概览 ────────────────────────────────────────────────

      /** 概览页的默认载入态。单独挂这个组件时不至于白屏。 */
      const IDLE_ASYNC = { data: null, loading: false, error: null, reload: () => {} }

      function Overview(props) {
        const overview = props.overview || IDLE_ASYNC
        const onRefresh = props.onRefresh || overview.reload
        const onNavigate = typeof props.onNavigate === 'function' ? props.onNavigate : null
        const value = overview.data || {}
        const missing = Array.isArray(value.missing) ? value.missing : []
        const persona = value.persona || {}
        const affection = value.affection || {}
        const mood = value.mood || {}
        const memory = value.memory || {}
        const diary = value.diary || {}
        const go = (key) => (onNavigate === null ? undefined : () => onNavigate(key))
        const absent = (key) => missing.indexOf(key) >= 0

        const moodNote = mood.second
          ? moodName(mood.second) + ' 掺着，' + sourceText(mood.source)
          : sourceText(mood.source)

        const blocks = [
          {
            key: 'persona',
            label: '当前人设',
            to: 'persona',
            value: absent('persona') ? '—' : text(persona.name, '未选'),
            note: absent('persona')
              ? '人设状态没拿到'
              : persona.mode
                ? '生效范围 ' + sourceText(persona.mode)
                : '生效范围未知',
          },
          {
            key: 'affection',
            label: '好感度',
            to: 'memory',
            value: absent('affection') ? '—' : count(affection.value),
            note: absent('affection') ? '好感度没拿到' : levelLabelOf(affection.level, affection.value),
          },
          {
            key: 'mood',
            label: '今日心情',
            to: 'mood',
            value: absent('mood') ? '—' : moodName(mood.first) || '未算',
            note: absent('mood') ? '心情没算出来' : moodNote,
          },
          {
            key: 'memory',
            label: '记忆卡',
            to: 'memory',
            value: absent('memory') ? '—' : count(memory.total),
            note: absent('memory')
              ? '记忆库没连上'
              : memory.today === undefined
                ? '今日新增待回填'
                : '今日新增 ' + count(memory.today) + ' 张',
          },
          {
            key: 'diary',
            label: '日记',
            to: 'diary',
            value: absent('diary') ? '—' : '在写',
            note: absent('diary') ? '日记目录没读到' : '日记在按月记录',
          },
        ]

        return h(
          Pane,
          {
            title: '概览',
            tone: 'overview',
            note: '五块状态一屏看完，点一块就跳过去。某一块拿不到就给空值，不拖累别的块。',
            action: h(Button, { onClick: onRefresh, disabled: overview.loading }, overview.loading ? '刷新中' : '刷新'),
          },
          overview.error ? h(Failure, { error: overview.error, onRetry: onRefresh }) : null,
          missing.length > 0
            ? h(Banner, { tone: 'warn' }, '有 ' + missing.length + ' 块没拿到数据，卡片上标了「待后端」，其余照常显示。')
            : null,
          h(
            'div',
            { className: 'gz-stats' },
            blocks.map((block) =>
              h(Stat, {
                key: block.key,
                label: block.label + (absent(block.key) ? '（待后端）' : ''),
                value: block.value,
                note: block.note,
                onClick: go(block.to),
                title: onNavigate === null ? undefined : '打开' + block.label,
              }),
            ),
          ),
          h(
            Card,
            { title: '口径说明' },
            h(KV, { label: '好感区间' }, RANGE_TEXT),
            h(KV, { label: '心情日界' }, '凌晨四点，同一自然日内结果确定'),
          ),
          overview.error ? null : h(EndpointTable, { group: 'overview' }),
        )
      }

      // ── 人设 ────────────────────────────────────────────────

      /** 后端可能回纯文本，也可能回 { text } 或 { body }，三种都接。 */
      function payloadText(data) {
        if (typeof data === 'string') return data
        if (data !== null && typeof data === 'object') {
          if (typeof data.text === 'string') return data.text
          if (typeof data.body === 'string') return data.body
        }
        return ''
      }

      /** 后缀同理，形状多一种 { suffix }。 */
      function suffixTextOf(data) {
        if (typeof data === 'string') return data
        if (data !== null && typeof data === 'object') {
          if (typeof data.suffix === 'string') return data.suffix
          if (typeof data.text === 'string') return data.text
        }
        return ''
      }

      function stripExt(name) {
        return String(name === undefined || name === null ? '' : name).replace(/\.[^.\\/]+$/, '')
      }

      /** 单条导出成 .md，文件名去掉路径分隔符与保留字符。 */
      function downloadPersona(name, body) {
        const safe = String(name === undefined || name === null ? 'persona' : name)
          .replace(/[\\/:*?"<>|]/g, '_')
          .slice(0, 60)
        const fileName = (safe === '' ? 'persona' : safe) + '.md'
        const blob = new Blob([String(body === undefined || body === null ? '' : body)], { type: 'text/markdown;charset=utf-8' })
        const url = URL.createObjectURL(blob)
        const anchor = document.createElement('a')
        anchor.href = url
        anchor.download = fileName
        anchor.style.display = 'none'
        document.body.appendChild(anchor)
        anchor.click()
        document.body.removeChild(anchor)
        setTimeout(() => URL.revokeObjectURL(url), 2000)
      }

      function Persona({ onNotice }) {
        const status = useAsync(() => api.personaStatus(), 'persona-status')
        const suffixState = useAsync(() => api.personaSuffix(), 'persona-suffix')

        const [busy, setBusy] = useState('')
        const [error, setError] = useState('')
        const [texts, setTexts] = useState({})
        const [expandedId, setExpandedId] = useState(null)
        const [textBusyId, setTextBusyId] = useState('')
        const [renameId, setRenameId] = useState(null)
        const [renameValue, setRenameValue] = useState('')
        const [confirmId, setConfirmId] = useState(null)
        const [form, setForm] = useState({ name: '', body: '' })
        const [suffixDraft, setSuffixDraft] = useState(null)

        const value = status.data || {}
        const current = value.current || {}
        const list = Array.isArray(value.personas) ? value.personas : []
        const workspaces = Array.isArray(value.workspaces) ? value.workspaces : []
        const mode = text(value.mode, 'global')
        const globalOn = value.enabled !== false
        /** 用户没动过就跟着后端走，动过就用草稿。 */
        const suffixValue = suffixDraft !== null ? suffixDraft : suffixTextOf(suffixState.data)

        const scopes = [
          ['global', '全局'],
          ['workspace', '工作区'],
          ['session', '会话'],
        ]

        const notify = (message) => {
          if (typeof onNotice === 'function') onNotice(message)
        }

        /** 一次动作的统一入口。成功后刷新状态，失败把原因留在页内。 */
        const run = (key, payload, after) => {
          if (busy !== '') return
          setBusy(key)
          setError('')
          api.personaMutate(payload).then(
            (data) => {
              setBusy('')
              if (typeof after === 'function') after(data)
              status.reload()
              notify('已保存')
            },
            (failure) => {
              setBusy('')
              setError(explain(failure))
            },
          )
        }

        /** 正文按需取，取过的留在内存里不重复拉。 */
        const loadText = (item, after) => {
          if (typeof texts[item.id] === 'string') {
            if (typeof after === 'function') after(texts[item.id])
            return
          }
          setTextBusyId(item.id)
          setError('')
          api.personaText(item.id).then(
            (data) => {
              const body = payloadText(data)
              setTexts((prev) => Object.assign({}, prev, { [item.id]: body }))
              setTextBusyId('')
              if (typeof after === 'function') after(body)
            },
            (failure) => {
              setTextBusyId('')
              setError(explain(failure))
            },
          )
        }

        const toggleText = (item) => {
          if (expandedId === item.id) {
            setExpandedId(null)
            return
          }
          setExpandedId(item.id)
          loadText(item, null)
        }

        const exportOne = (item) => {
          loadText(item, (body) => {
            downloadPersona(item.name || item.id, body)
            notify('已导出 ' + (item.name || item.id) + '.md')
          })
        }

        const startRename = (item) => {
          setConfirmId(null)
          setRenameId(item.id)
          setRenameValue(text(item.name, item.id))
        }

        const cancelRename = () => {
          setRenameId(null)
          setRenameValue('')
        }

        const saveRename = (item) => {
          const name = renameValue.trim()
          if (name === '') {
            setError('名字不能空')
            return
          }
          if (name.length > 60) {
            setError('名字最多 60 字')
            return
          }
          run('rename:' + item.id, { action: 'rename', id: item.id, name }, () => cancelRename())
        }

        const onPickFile = (event) => {
          const input = event.target
          const file = input && input.files ? input.files[0] : null
          if (input) input.value = ''
          if (!file) return
          const reader = new FileReader()
          reader.onload = () => {
            const body = String(reader.result === null || reader.result === undefined ? '' : reader.result)
            setForm((prev) => ({ name: prev.name || stripExt(file.name), body }))
          }
          reader.onerror = () => setError('文件读不出来')
          reader.readAsText(file, 'utf-8')
        }

        const submitForm = (action) => {
          const name = form.name.trim()
          const body = form.body
          if (name === '') {
            setError('名字不能空')
            return
          }
          if (name.length > 60) {
            setError('名字最多 60 字')
            return
          }
          if (body.trim() === '') {
            setError('正文不能空，选一个文件或者直接粘进来')
            return
          }
          if (body.length > 64000) {
            setError('正文最多 64000 字，现在 ' + body.length + ' 字')
            return
          }
          if (list.some((item) => item.name === name)) {
            setError('已经有一条同名的人设')
            return
          }
          run(action + ':' + name, { action, name, text: body }, () => setForm({ name: '', body: '' }))
        }

        const saveSuffix = () => {
          run('suffix', { action: 'set-suffix', text: suffixValue }, () => {
            setSuffixDraft(null)
            suffixState.reload()
          })
        }

        const resetSuffix = () => {
          setSuffixDraft(null)
          suffixState.reload()
        }

        const copyPath = (target) => {
          const body = String(target === undefined || target === null ? '' : target)
          if (body === '') {
            setError('这一项后端还没回')
            return
          }
          if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
            navigator.clipboard.writeText(body).then(
              () => notify('路径已复制'),
              () => setError('剪贴板不给用，手动选中复制'),
            )
            return
          }
          setError('这个浏览器没给剪贴板权限，手动选中复制')
        }

        const rows = list.map((item) => {
          const isCurrent = item.current === true || (current.id !== undefined && current.id === item.id)
          const expanded = expandedId === item.id
          const renaming = renameId === item.id
          const confirming = confirmId === item.id
          const body = texts[item.id]
          const chars = item.chars === undefined ? (typeof body === 'string' ? body.length : undefined) : item.chars
          const sourceLabel = item.builtin === true ? '内置' : item.source === 'imported' ? '导入' : '自建'

          return h(
            'li',
            { key: item.id, className: 'gz-persona-row' },
            h(
              'div',
              { className: 'gz-persona-line' },
              renaming
                ? h('input', {
                    className: 'gz-input gz-input-inline',
                    value: renameValue,
                    maxLength: 64,
                    'aria-label': '新人设名',
                    onChange: (event) => setRenameValue(event.target.value),
                    onKeyDown: (event) => {
                      if (event.key === 'Enter') saveRename(item)
                      if (event.key === 'Escape') cancelRename()
                    },
                  })
                : h('span', { className: 'gz-persona-name', title: text(item.name, item.id) }, text(item.name, item.id)),
              h(
                'span',
                { className: 'gz-persona-badges' },
                isCurrent ? h(Badge, { tone: 'accent' }, '当前') : null,
                item.enabled === false ? h(Badge, { tone: 'warn' }, '已停用') : null,
              ),
              h(
                'span',
                { className: 'gz-persona-meta' },
                h('span', null, sourceLabel),
                chars === undefined ? null : h('span', null, count(chars) + ' 字'),
              ),
            ),
            h(
              'div',
              { className: 'gz-persona-actions' },
              renaming
                ? [
                    h(Button, { key: 'ok', tone: 'primary', onClick: () => saveRename(item), disabled: busy !== '' }, '保存'),
                    h(Button, { key: 'no', onClick: cancelRename }, '取消'),
                  ]
                : confirming
                  ? [
                      h('span', { key: 'ask', className: 'gz-muted' }, '删掉「' + text(item.name, item.id) + '」？'),
                      h(
                        Button,
                        {
                          key: 'yes',
                          tone: 'danger',
                          onClick: () =>
                            run('remove:' + item.id, { action: 'remove', id: item.id }, () => {
                              setConfirmId(null)
                              setExpandedId(null)
                            }),
                          disabled: busy !== '',
                        },
                        '确认删除',
                      ),
                      h(Button, { key: 'no', onClick: () => setConfirmId(null) }, '取消'),
                    ]
                  : [
                      isCurrent
                        ? null
                        : h(
                            Button,
                            { key: 'cur', onClick: () => run('current:' + item.id, { action: 'set-current', id: item.id }) },
                            '设为当前',
                          ),
                      h(
                        Button,
                        {
                          key: 'enabled',
                          onClick: () => run('enabled:' + item.id, { action: 'set-enabled', id: item.id, enabled: item.enabled === false }),
                        },
                        item.enabled === false ? '启用' : '停用',
                      ),
                      h(Button, { key: 'full', onClick: () => toggleText(item) }, expanded ? '收起' : '全文'),
                      h(Button, { key: 'export', onClick: () => exportOne(item) }, textBusyId === item.id ? '取正文' : '导出'),
                      h(Button, { key: 'rename', onClick: () => startRename(item) }, '改名'),
                      h(Button, { key: 'remove', tone: 'danger', onClick: () => { setConfirmId(item.id); setRenameId(null) } }, '删除'),
                    ],
            ),
            expanded
              ? h(
                  'div',
                  { className: 'gz-full' },
                  textBusyId === item.id && typeof body !== 'string'
                    ? h(Loading, null)
                    : typeof body === 'string'
                      ? h('pre', { className: 'gz-pre' }, body)
                      : h('p', { className: 'gz-muted' }, '正文取不到'),
                )
              : null,
          )
        })

        const workspaceRows = workspaces.map((row) => {
          const cwd = text(row.cwd || row.path, '')
          const picked = text(row.personaId || row.id, '')
          return h(
            'div',
            { key: cwd, className: 'gz-ws-row' },
            h('code', { className: 'gz-path' }, cwd === '' ? '未命名目录' : cwd),
            h(
              'select',
              {
                className: 'gz-select',
                value: picked,
                disabled: busy !== '',
                'aria-label': '这个目录用哪个人设',
                onChange: (event) =>
                  run('ws:' + cwd, {
                    action: 'set-workspace-persona',
                    cwd,
                    personaId: event.target.value === '' ? null : event.target.value,
                  }),
              },
              h('option', { value: '' }, '跟随全局'),
              list.map((item) => h('option', { key: item.id, value: item.id }, text(item.name, item.id))),
            ),
          )
        })

        return h(
          Pane,
          {
            title: '人设',
            tone: 'persona',
            note: '三档生效范围越细越优先，切换后下一条消息生效。正文按需取，列表里不带全文。',
            action: h(Button, { onClick: status.reload, disabled: status.loading }, status.loading ? '刷新中' : '刷新'),
          },
          status.error ? h(Failure, { error: status.error, onRetry: status.reload }) : null,
          error ? h(Banner, { tone: 'error' }, error) : null,
          h(
            Card,
            {
              title: '当前生效',
              note: '全局这一档可以整个关掉，工作区与会话两档照样生效。',
              action: h(
                Button,
                {
                  onClick: () => run('global', { action: 'set-enabled-global', enabled: !globalOn }),
                  disabled: busy !== '',
                },
                globalOn ? '不启用全局人设' : '恢复全局人设',
              ),
            },
            h(
              'div',
              { className: 'gz-grid gz-grid-tight' },
              h(KV, { label: '人设' }, text(current.name, value.currentName || '未选')),
              h(KV, { label: '来源' }, text(current.source, '—')),
              h(KV, { label: '字数' }, current.chars === undefined ? '—' : count(current.chars) + ' 字'),
              h(KV, { label: '生效范围' }, globalOn ? sourceText(mode) : '全局已关闭'),
            ),
          ),
          h(
            Card,
            { title: '生效范围', note: '点一下就换档，三个档不是互斥开关，是越细越优先的阶梯。' },
            h(
              'div',
              { className: 'gz-scopes' },
              scopes.map((entry) =>
                h(
                  'button',
                  {
                    key: entry[0],
                    type: 'button',
                    className: 'gz-scope' + (mode === entry[0] ? ' is-on' : ''),
                    disabled: busy !== '',
                    onClick: () => run('mode:' + entry[0], { action: 'set-mode', mode: entry[0] }),
                  },
                  entry[1],
                ),
              ),
            ),
            h(
              'p',
              { className: 'gz-muted' },
              '全局是底，工作区盖全局，会话盖工作区。会话档另有「本会话不启用」这一档，命中后不再往下回落。逐个会话挑人设在输入框上方那条小条上做。',
            ),
          ),
          h(
            Card,
            {
              title: '工作区生效规则',
              note: workspaces.length === 0 ? '还没有目录，在某个项目里发过一条消息就会出现' : '共 ' + workspaces.length + ' 个目录',
            },
            workspaces.length === 0
              ? h(Empty, { title: '没有已知目录', note: '目录清单由「库里挑过的」并上「本次进程见过的」，后者要发过消息才出现。' })
              : h('div', { className: 'gz-ws-list' }, workspaceRows),
          ),
          h(
            Card,
            {
              title: '人设列表',
              note: list.length === 0 ? '还没有人设，下面新建一条' : '共 ' + list.length + ' 条，人设库只有导入与自建两种来源',
            },
            list.length === 0
              ? h(Empty, { title: '人设库是空的', note: '在下面填名字与正文，或者选一个 .md 文件导入。' })
              : h('ul', { className: 'gz-rows' }, rows),
          ),
          h(
            Card,
            { title: '新建人设', note: '填名字与正文就能建。也可以选文件，正文会读进来，名字取文件名。' },
            h(
              'div',
              { className: 'gz-form' },
              h(
                'label',
                { className: 'gz-field' },
                h('span', { className: 'gz-field-label' }, '名字'),
                h('input', {
                  className: 'gz-input',
                  value: form.name,
                  maxLength: 64,
                  placeholder: '最多 60 字，全局唯一',
                  onChange: (event) => setForm((prev) => ({ name: event.target.value, body: prev.body })),
                }),
              ),
              h(
                'label',
                { className: 'gz-field' },
                h('span', { className: 'gz-field-label' }, '正文'),
                h('textarea', {
                  className: 'gz-textarea',
                  value: form.body,
                  rows: 8,
                  placeholder: '把人设提示词贴进来，上限 64000 字',
                  onChange: (event) => setForm((prev) => ({ name: prev.name, body: event.target.value })),
                }),
              ),
              h(
                'div',
                { className: 'gz-actions' },
                h(
                  'label',
                  { className: 'gz-file' },
                  '选择文件',
                  h('input', {
                    type: 'file',
                    accept: '.md,.markdown,.txt,text/markdown,text/plain',
                    style: { display: 'none' },
                    onChange: onPickFile,
                  }),
                ),
                h('span', { className: 'gz-muted' }, count(form.body.length) + ' 字'),
                h(Button, { tone: 'primary', onClick: () => submitForm('create'), disabled: busy !== '' }, busy.indexOf('create:') === 0 ? '新建中' : '新建'),
                h(Button, { onClick: () => submitForm('import'), disabled: busy !== '' }, busy.indexOf('import:') === 0 ? '导入中' : '导入'),
              ),
            ),
          ),
          h(
            Card,
            {
              title: '后缀提示词',
              note: '独立成段，不随人设启停。保存前后端会留备份。',
              action: suffixState.loading ? h('span', { className: 'gz-muted' }, '读取中') : null,
            },
            suffixState.error ? h(Failure, { error: suffixState.error, onRetry: resetSuffix }) : null,
            suffixState.loading && suffixState.data === null
              ? h(Loading, null)
              : h(
                  'div',
                  { className: 'gz-form' },
                  h('textarea', {
                    className: 'gz-textarea gz-textarea-tall',
                    value: suffixValue,
                    rows: 10,
                    placeholder: '这一段追加在工具指导之后，全局生效',
                    onChange: (event) => setSuffixDraft(event.target.value),
                  }),
                  h(
                    'div',
                    { className: 'gz-actions' },
                    h('span', { className: 'gz-muted' }, count(suffixValue.length) + ' 字'),
                    h(Button, { tone: 'primary', onClick: saveSuffix, disabled: busy !== '' }, busy === 'suffix' ? '保存中' : '保存后缀'),
                    h(Button, { onClick: resetSuffix, disabled: busy !== '' }, '恢复原值'),
                  ),
                ),
          ),
          h(
            Card,
            { title: '数据位置', note: '两个路径只读，点复制拿走。' },
            h(
              'div',
              { className: 'gz-kv-row' },
              h('span', { className: 'gz-kv-key' }, '人设库'),
              h('code', { className: 'gz-path' }, text(value.storePath, '后端没回')),
              h(Button, { onClick: () => copyPath(value.storePath) }, '复制'),
            ),
            h(
              'div',
              { className: 'gz-kv-row' },
              h('span', { className: 'gz-kv-key' }, '会话选择'),
              h('code', { className: 'gz-path' }, text(value.picksPath, '后端没回')),
              h(Button, { onClick: () => copyPath(value.picksPath) }, '复制'),
            ),
          ),
          h(EndpointTable, { group: 'persona' }),
        )
      }

      // ── 输入框席位 ──────────────────────────────────────────
      //
      // 小条在 conversation.composer.dock，开场 chip 在 conversation.hero.options。
      // 两处各自持有下拉状态，面板是同一个组件，挂在自己的容器里。
      // 会话 id 一律从插槽 props 取。取不到时小条只显示状态、不给按钮，
      // 也不报错，免得老宿主上冒出一句看不懂的红字。

      /** 从 status 里挑出「这个会话现在实际用谁」，会话档三态都在这里收口。 */
      function dockView(value) {
        const mode = text(value.mode, 'global')
        const list = Array.isArray(value.personas) ? value.personas : []
        const nameOf = (id, fallback) => {
          if (id === undefined || id === null || id === '') return text(fallback, '')
          const hit = list.find((item) => item.id === id)
          return hit ? text(hit.name, hit.id) : text(fallback, id)
        }
        /** 会话里选的是谁。可能是 id 字符串，也可能是 { id } 对象，两种都接。 */
        const rawPick = value.sessionPersona
        const sessionPick = rawPick === null || rawPick === undefined
          ? ''
          : typeof rawPick === 'string'
            ? rawPick
            : text(rawPick.id, '')
        /**
         * 会话档第三态。后端给 sessionOff 布尔最准，只给 sessionPersona: 'none' 时也认，
         * 免得两种表示里少一种就显示成「回落到全局」。
         */
        const sessionOff = mode === 'session' && (value.sessionOff === true || sessionPick === 'none')
        const effective = value.effective !== null && value.effective !== undefined && value.effective.id !== undefined
          ? value.effective
          : null
        let shown
        if (sessionOff) {
          shown = '本会话不启用人设'
        } else if (effective === null) {
          shown = nameOf(value.current && value.current.id, value.currentName)
        } else {
          shown = nameOf(effective.id, effective.name)
        }
        if (!sessionOff && mode === 'session' && effective !== null) {
          if (effective.source === 'global') shown = shown + ' · 跟随全局'
          else if (effective.source === 'workspace') shown = shown + ' · 跟随工作区'
        } else if (!sessionOff && mode === 'workspace') {
          shown = shown + ' · 工作区'
        }
        return { mode, sessionOff, effective, shown, sessionPick, list }
      }

      function PersonaDock(props) {
        const sessionId = typeof props?.sessionId === 'string' ? props.sessionId : ''
        const usable = sessionId !== ''
        const [state, setState] = useState({ status: 'loading', value: null })
        const [busy, setBusy] = useState(false)
        const [failure, setFailure] = useState('')
        const [picker, setPicker] = useState({ open: false, value: null, mode: 'global', busy: false, failure: '' })
        const wrapRef = useRef(null)
        const panelRef = useRef(null)
        const openerRef = useRef(null)

        const load = useCallback(() => {
          const query = usable ? { sessionId } : undefined
          api.personaStatus(query).then(
            (value) => setState({ status: 'ready', value }),
            () => setState({ status: 'error', value: null }),
          )
        }, [sessionId, usable])

        useEffect(() => {
          load()
        }, [load])

        const closePicker = () => {
          setPicker((prev) => Object.assign({}, prev, { open: false, busy: false, failure: '' }))
          const opener = openerRef.current
          if (opener !== null && opener !== undefined && typeof opener.focus === 'function') {
            try {
              opener.focus()
            } catch (error) {
              // 打开它的元素可能已经不在了。
            }
          }
        }

        usePickerDismiss(picker.open, wrapRef, panelRef, closePicker)

        /** 提交后重新拉一份，避免 mutate 回包形状与 status 不一致时界面漂移。 */
        const run = (payload) => {
          if (busy) return
          setBusy(true)
          setFailure('')
          api.personaMutate(Object.assign({ sessionId }, payload)).then(
            () => {
              setBusy(false)
              load()
            },
            (error) => {
              setBusy(false)
              setFailure(explain(error))
            },
          )
        }

        const pick = (personaId) => {
          if (picker.busy === true) return
          setPicker((prev) => Object.assign({}, prev, { busy: true, failure: '' }))
          submitSessionPick(
            sessionId,
            'dock',
            picker.mode,
            personaId,
            () => {
              setPicker((prev) => Object.assign({}, prev, { open: false, busy: false }))
              load()
            },
            (message) => setPicker((prev) => Object.assign({}, prev, { busy: false, failure: message })),
          )
        }

        if (state.status === 'loading') return null
        if (state.status === 'error') return null

        const value = state.value || {}
        if (value.enabled === false) {
          return h(
            'div',
            { className: 'gz-dock-wrap' },
            h('div', { className: 'gz-dock' }, h('span', { className: 'gz-dock-label' }, '人设'), h('span', { className: 'gz-dock-note' }, '全局已关闭')),
          )
        }

        const view = dockView(value)
        /** 打开下拉。面板挂在容器里，锚点就是容器自己，不用算屏幕坐标。 */
        const openPicker = (event) => {
          if (picker.open === true) {
            setPicker((prev) => Object.assign({}, prev, { open: false, busy: false, failure: '' }))
            return
          }
          openerRef.current = event !== null && event !== undefined ? event.currentTarget : null
          setPicker({ open: true, value, mode: view.mode, busy: false, failure: '' })
        }

        const parts = [h('span', { key: 'label', className: 'gz-dock-label' }, '人设')]

        if (usable && view.mode === 'session') {
          parts.push(
            h(
              'button',
              {
                key: 'name',
                type: 'button',
                className: 'gz-dock-name',
                disabled: busy,
                title: view.shown,
                'aria-haspopup': 'dialog',
                'aria-expanded': picker.open === true,
                onClick: openPicker,
              },
              view.shown + ' ▾',
            ),
          )
          if (view.sessionPick !== '' && view.sessionPick !== 'none') {
            parts.push(
              h(
                'button',
                {
                  key: 'clear',
                  type: 'button',
                  className: 'gz-dock-clear',
                  disabled: busy,
                  title: '清除本会话的选择，回到跟随上游',
                  onClick: () => run({ action: 'set-session-persona', personaId: null }),
                },
                '×',
              ),
            )
          }
        } else {
          parts.push(h('span', { key: 'name', className: 'gz-dock-value', title: view.shown }, view.shown))
        }

        if (usable) {
          for (const option of ['global', 'session']) {
            parts.push(
              h(
                'button',
                {
                  key: 'mode-' + option,
                  type: 'button',
                  className: view.mode === option ? 'gz-dock-chip is-on' : 'gz-dock-chip',
                  disabled: busy,
                  onClick: () => run({ action: 'set-mode', mode: option }),
                },
                option === 'global' ? '全局' : '会话',
              ),
            )
          }
        }

        if (failure !== '') {
          parts.push(h('span', { key: 'failure', className: 'gz-dock-note', title: failure }, failure))
        }

        return h(
          'div',
          { className: 'gz-dock-wrap', ref: wrapRef },
          h('div', { className: 'gz-dock', 'data-guizang-mode': view.mode }, parts),
          picker.open === true
            ? h(PersonaPickerMenu, {
                value: picker.value || {},
                busy: picker.busy === true,
                failure: picker.failure,
                onPick: pick,
                panelRef,
              })
            : null,
        )
      }

      /**
       * 会话人设下拉面板。公用一份，小条与开场 chip 各自挂在自己的容器里。
       *
       * 第一项固定是「此会话不启用人设」，提交 personaId: 'none'。那一档是终止符，
       * 命中后不再往工作区 / 全局回落，与「清除选择」（personaId: null，会继续回落）
       * 是两件事，所以清除单独放在小条上的 × 按钮里。
       */
      function PersonaPickerMenu({ value, busy, failure, onPick, panelRef }) {
        const view = dockView(value)
        const list = Array.isArray(value.personas) ? value.personas.filter((item) => item.enabled !== false) : []
        const items = [
          h(
            'button',
            {
              key: 'none',
              type: 'button',
              className: view.sessionOff ? 'gz-pop-item is-on is-special' : 'gz-pop-item is-special',
              disabled: busy === true,
              title: '此会话不启用人设（不回落到全局）',
              onClick: () => onPick('none'),
            },
            h('span', { className: 'gz-pop-item-name' }, '此会话不启用人设（不回落到全局）'),
            h('span', { className: 'gz-pop-item-side' }, view.sessionOff ? '当前' : ''),
          ),
        ]
        for (const item of list) {
          const on = !view.sessionOff && view.sessionPick === item.id
          const right = item.chars === undefined ? '' : count(item.chars) + ' 字'
          items.push(
            h(
              'button',
              {
                key: item.id,
                type: 'button',
                className: on ? 'gz-pop-item is-on' : 'gz-pop-item',
                disabled: busy === true,
                title: text(item.name, item.id),
                onClick: () => onPick(item.id),
              },
              h('span', { className: 'gz-pop-item-name' }, text(item.name, item.id)),
              h('span', { className: 'gz-pop-item-side' }, right),
            ),
          )
        }
        return h(
          'div',
          { className: 'gz-pop', role: 'dialog', 'aria-label': '选择本会话的人设', ref: panelRef },
          h('div', { className: 'gz-pop-list' }, items),
          list.length === 0 ? h('p', { className: 'gz-pop-note' }, '人设库是空的，先去设置页「归藏 · 人设」建一条。') : null,
          failure === '' || failure === undefined || failure === null ? null : h('p', { className: 'gz-pop-failure' }, failure),
        )
      }

      /**
       * 下拉的关闭行为。Esc 关，点容器外关，打开时把焦点送进面板。
       * 容器把按钮与面板一起包住，点按钮本身不算外部，交给按钮自己开关。
       */
      function usePickerDismiss(open, wrapRef, panelRef, onClose) {
        useEffect(() => {
          if (open !== true) return undefined
          if (typeof document === 'undefined' || document === null) return undefined
          const onKeyDown = (event) => {
            if (event.key !== 'Escape') return
            event.preventDefault()
            onClose()
          }
          const onPointerDown = (event) => {
            const wrap = wrapRef.current
            if (wrap !== null && wrap !== undefined && typeof wrap.contains === 'function' && wrap.contains(event.target)) return
            onClose()
          }
          document.addEventListener('keydown', onKeyDown)
          document.addEventListener('pointerdown', onPointerDown, true)
          const panel = panelRef.current
          const first =
            panel !== null && panel !== undefined && typeof panel.querySelector === 'function'
              ? panel.querySelector('button:not([disabled])')
              : null
          if (first !== null && first !== undefined && typeof first.focus === 'function') {
            try {
              first.focus()
            } catch (error) {
              console.warn('[guizang] 下拉聚焦失败', error)
            }
          }
          return () => {
            document.removeEventListener('keydown', onKeyDown)
            document.removeEventListener('pointerdown', onPointerDown, true)
          }
        }, [open])
      }

      /** 提交一个会话级选择。从开场页选时先把档位拨到会话档，否则会被阶梯直接忽略。 */
      function submitSessionPick(sessionId, origin, mode, personaId, onDone, onFail) {
        const needPromote = origin === 'hero' && mode !== 'session'
        const scoped = needPromote ? api.personaMutate({ action: 'set-mode', mode: 'session' }) : Promise.resolve(null)
        scoped
          .then(() => api.personaMutate({ action: 'set-session-persona', sessionId, personaId }))
          .then(
            () => onDone(),
            (error) => onFail(explain(error)),
          )
      }

      /** 新会话起始页的 chip，与「工作目录」并排。 */
      function PersonaHeroChip(props) {
        const sessionId = typeof props?.sessionId === 'string' ? props.sessionId : ''
        const [state, setState] = useState({ status: 'loading', value: null })
        const [picker, setPicker] = useState({ open: false, value: null, mode: 'global', busy: false, failure: '' })
        const wrapRef = useRef(null)
        const panelRef = useRef(null)
        const openerRef = useRef(null)

        const load = useCallback(() => {
          if (sessionId === '') return
          api.personaStatus({ sessionId }).then(
            (value) => setState({ status: 'ready', value }),
            () => setState({ status: 'error', value: null }),
          )
        }, [sessionId])

        useEffect(() => {
          load()
        }, [load])

        const closePicker = () => {
          setPicker((prev) => Object.assign({}, prev, { open: false, busy: false, failure: '' }))
          const opener = openerRef.current
          if (opener !== null && opener !== undefined && typeof opener.focus === 'function') {
            try {
              opener.focus()
            } catch (error) {
              // 同上。
            }
          }
        }

        usePickerDismiss(picker.open, wrapRef, panelRef, closePicker)

        const pick = (personaId) => {
          if (picker.busy === true) return
          setPicker((prev) => Object.assign({}, prev, { busy: true, failure: '' }))
          submitSessionPick(
            sessionId,
            'hero',
            picker.mode,
            personaId,
            () => {
              setPicker((prev) => Object.assign({}, prev, { open: false, busy: false }))
              load()
            },
            (message) => setPicker((prev) => Object.assign({}, prev, { busy: false, failure: message })),
          )
        }

        if (sessionId === '') return null
        if (state.status !== 'ready') return null

        const value = state.value || {}
        if (value.enabled === false && value.mode !== 'session') return null

        const view = dockView(value)
        const openPicker = (event) => {
          if (picker.open === true) {
            setPicker((prev) => Object.assign({}, prev, { open: false, busy: false, failure: '' }))
            return
          }
          openerRef.current = event !== null && event !== undefined ? event.currentTarget : null
          setPicker({ open: true, value, mode: view.mode, busy: false, failure: '' })
        }

        return h(
          'div',
          { className: 'gz-hero-wrap', ref: wrapRef },
          h(
            'button',
            {
              type: 'button',
              className: 'gz-hero',
              title: '开场前先挑人设',
              'aria-haspopup': 'dialog',
              'aria-expanded': picker.open === true,
              onClick: openPicker,
            },
            h('span', { className: 'gz-hero-label' }, '人设'),
            h('span', { className: 'gz-hero-name' }, view.shown || '未选'),
            h('span', { className: 'gz-hero-caret' }, '▾'),
          ),
          picker.open === true
            ? h(PersonaPickerMenu, {
                value: picker.value || {},
                busy: picker.busy === true,
                failure: picker.failure,
                onPick: pick,
                panelRef,
              })
            : null,
        )
      }

      // ── 潮信 ────────────────────────────────────────────────

      const PAGE_SIZE = 20
      const AFFECTION_TRACK_TOP = 0
      const AFFECTION_TRACK_HEIGHT = 360

      const LINES = { emotion: '情感线', work: '工作线' }
      const KINDS = { fact: '事实', state: '状态', preference: '喜好', decision: '决定', lesson: '教训' }
      const STATUSES = { active: '活', archived: '归档', trashed: '回收站', pending: '待审' }
      const REASONS = {
        decay: '衰减到底',
        window_closed: '窗口结束',
        state_expired: '状态过期',
        manual: '手动归档',
        merged: '合并归档',
      }
      const PHASES = { past: '已结束', active: '进行中', upcoming: '待开始' }
      const CONFIDENCES = { confirmed: '确认', inferred: '推断', uncertain: '拿不准' }
      const REVIEWS = { recall: '召回', useful: '有用', forgot: '忘了', wrong: '说错', fix: '修正' }
      const FIELDS = {
        title: '标题',
        body: '正文',
        tags: '标签',
        kind: '类型',
        layer: '层级',
        window_id: '窗口',
        status: '状态',
        create: '创建',
      }
      const LOG_ACTIONS = {
        write: '写入',
        search: '检索',
        archive: '归档',
        review: '复习',
        window: '窗口',
        window_cancel: '取消窗口',
        trash: '回收站',
        restore: '恢复',
        prompt: '提示词',
        backup: '备份',
      }

      /** 把负一百到正一百映射到 top 到 top + height，竖柱与折线共用。 */
      function valueToY(value, top, height) {
        const clamped = Math.max(-100, Math.min(100, Number(value) || 0))
        return top + ((100 - clamped) / 200) * height
      }

      function percent(value) {
        const number = Number(value)
        if (!Number.isFinite(number)) return '—'
        return Math.round(Math.max(0, Math.min(1, number)) * 100) + '%'
      }

      function bytes(value) {
        const size = Number(value)
        if (!Number.isFinite(size) || size <= 0) return '—'
        if (size < 1024) return size + ' B'
        if (size < 1024 * 1024) return (size / 1024).toFixed(1) + ' KB'
        return (size / 1024 / 1024).toFixed(1) + ' MB'
      }

      function formatRange(starts, ends) {
        if (!Number.isFinite(Number(starts)) || !Number.isFinite(Number(ends))) return '时间未定'
        return formatTime(starts) + ' 至 ' + formatTime(ends)
      }

      /** 秒时间戳转成 datetime-local 要的字符串。 */
      function datetimeLocal(seconds) {
        const number = Number(seconds)
        if (!Number.isFinite(number) || number <= 0) return ''
        const date = new Date(number * 1000)
        return (
          date.getFullYear() +
          '-' +
          pad(date.getMonth() + 1) +
          '-' +
          pad(date.getDate()) +
          'T' +
          pad(date.getHours()) +
          ':' +
          pad(date.getMinutes())
        )
      }

      /** datetime-local 的值转成带时区的 ISO 串，空值给 null。 */
      function isoFromLocal(value) {
        if (value === undefined || value === null || value === '') return null
        const date = new Date(value)
        if (Number.isNaN(date.getTime())) return null
        const offset = -date.getTimezoneOffset()
        const sign = offset >= 0 ? '+' : '-'
        const abs = Math.abs(offset)
        return (
          date.getFullYear() +
          '-' +
          pad(date.getMonth() + 1) +
          '-' +
          pad(date.getDate()) +
          'T' +
          pad(date.getHours()) +
          ':' +
          pad(date.getMinutes()) +
          ':00' +
          sign +
          pad(Math.floor(abs / 60)) +
          ':' +
          pad(abs % 60)
        )
      }

      function phaseOf(win) {
        const now = Math.floor(Date.now() / 1000)
        const start = Number(win.starts_at)
        const end = Number(win.ends_at)
        if (!Number.isFinite(start) || !Number.isFinite(end)) return 'past'
        if (end < now) return 'past'
        if (start > now) return 'upcoming'
        return 'active'
      }

      function windowCount(win) {
        if (Number.isFinite(Number(win.card_count))) return Number(win.card_count)
        if (Array.isArray(win.cards)) return win.cards.length
        return 0
      }

      /** 好感变化的增量。后端直接给 delta，正负都在，不再从标题里抠。 */
      function affectionDeltaOf(item) {
        const number = Number(item.delta)
        return Number.isFinite(number) ? number : null
      }

      /** 变化前的数值。 */
      function affectionBeforeOf(item) {
        const number = Number(item.before)
        return Number.isFinite(number) ? number : null
      }

      /** 变化后的数值。 */
      function affectionAfterOf(item) {
        const number = Number(item.after)
        return Number.isFinite(number) ? number : null
      }

      /** 变化原因。后端直接给 reason。 */
      function affectionReasonOf(item) {
        return String(item.reason === undefined || item.reason === null ? '' : item.reason)
      }

      /** 三个来源通道的短词。 */
      const AFFECTION_SOURCES = { user: '用户', model: '模型', system: '系统' }

      function isLogFailure(result) {
        const line = String(result === undefined || result === null ? '' : result).toLowerCase()
        if (line === '') return false
        return (
          line.includes('fail') ||
          line.includes('error') ||
          line.includes('deny') ||
          line.includes('失败') ||
          line.includes('错误') ||
          line === 'false' ||
          line === '0'
        )
      }

      /** 同一轮里连着查的词并成一块，隔超过两分钟就当另一轮。 */
      function splitLogBlocks(items) {
        const blocks = []
        const gap = 120
        for (const item of items) {
          if (String(item.action || '') === 'search') {
            if (item.count !== undefined && item.count !== null) {
              blocks.push({ type: 'search', items: [item], count: Number(item.count) || 1 })
              continue
            }
            const last = blocks[blocks.length - 1]
            const at = Number(item.at) || 0
            const lastAt =
              last && last.type === 'search' && last.count === undefined
                ? Number(last.items[last.items.length - 1].at) || 0
                : 0
            if (last && last.type === 'search' && last.count === undefined && Math.abs(lastAt - at) <= gap) {
              last.items.push(item)
            } else {
              blocks.push({ type: 'search', items: [item] })
            }
          } else {
            blocks.push({ type: 'item', item })
          }
        }
        return blocks
      }

      function logQueryOf(item) {
        const raw = String(item.query || item.target || '').trim()
        return raw.replace(/^query:/, '')
      }

      function logHitsOf(item) {
        if (item.hits !== undefined && item.hits !== null) return String(item.hits)
        return ''
      }

      /** 下拉框。带一个不可见的标签给读屏。 */
      function Select({ label, value, options, onChange }) {
        return h(
          'select',
          { className: 'gz-select', value, 'aria-label': label, onChange: (event) => onChange(event.target.value) },
          options.map((row) => h('option', { key: row[0], value: row[0] }, row[1])),
        )
      }

      function LineChip({ line }) {
        const cls = 'gz-line gz-line-' + (line === 'work' ? 'work' : 'emotion')
        return h('span', { className: cls }, LINES[line] || line || '—')
      }

      function ConfidenceBadge({ level }) {
        if (level === undefined || level === null || level === '') return null
        const cls =
          level === 'confirmed'
            ? 'gz-badge gz-badge-ok'
            : level === 'inferred'
              ? 'gz-badge gz-badge-accent'
              : 'gz-badge'
        return h('span', { className: cls, title: '置信度 ' + (CONFIDENCES[level] || level) }, CONFIDENCES[level] || level)
      }

      // ── 好感 ────────────────────────────────────────────────

      function AffectionBlock({ state = IDLE_ASYNC }) {
        const [adjustOpen, setAdjustOpen] = useState(false)
        const [adjustDelta, setAdjustDelta] = useState('1')
        const [adjustReason, setAdjustReason] = useState('')
        const [adjustBusy, setAdjustBusy] = useState(false)
        const [adjustMessage, setAdjustMessage] = useState('')
        const [adjustFailed, setAdjustFailed] = useState(false)
        const data = state.data || {}
        const value = Number(data.value) || 0
        const history = Array.isArray(data.history) ? data.history : []
        const levels = Array.isArray(data.levels) ? data.levels.slice().sort((a, b) => a.min - b.min) : []
        const current = currentLevelOf(levels, value)
        const currentLabel = current === null ? levelLabelOf(data.level, value) : levelLabel(current.name, current.legacy)
        const maslow = current !== null && current.maslow !== '' ? current.maslow : ''

        const segments = levels.map((level, index) => ({
          name: level.name,
          legacy: level.legacy,
          from: level.min,
          to: index + 1 < levels.length ? levels[index + 1].min : 100,
          maslow: level.maslow,
        }))
        const marks = [-100, -50, 0, 50, 80, 100]
        /** 档与档的分界线，画在柱身上，一眼能数出九段。 */
        const dividers = segments.slice(1).map((segment) => segment.from)

        const zeroY = valueToY(0, AFFECTION_TRACK_TOP, AFFECTION_TRACK_HEIGHT)
        const valueY = valueToY(value, AFFECTION_TRACK_TOP, AFFECTION_TRACK_HEIGHT)

        const fail = (message, isFailed) => {
          setAdjustMessage(message)
          setAdjustFailed(isFailed === true)
        }

        /** 手动调整一次好感。只走用户通道，单次负十到十。 */
        const submitAdjust = () => {
          if (adjustBusy === true) return
          const delta = Number(adjustDelta)
          if (!Number.isInteger(delta) || delta < -10 || delta > 10) {
            fail('增减要填负十到十之间的整数', true)
            return
          }
          const reason = adjustReason.trim()
          if (reason === '') {
            fail('原因不能空', true)
            return
          }
          setAdjustBusy(true)
          setAdjustMessage('')
          setAdjustFailed(false)
          api.affectionAdjust({ delta, reason }).then(
            () => {
              setAdjustBusy(false)
              setAdjustMessage('已调整')
              setAdjustFailed(false)
              setAdjustReason('')
              state.reload()
            },
            (error) => {
              setAdjustBusy(false)
              fail(error !== null && error !== undefined && error.message ? error.message : '提交失败', true)
            },
          )
        }

        const adjustPanel = h(
          'div',
          { className: 'gz-form gz-adjust' },
          h(
            'div',
            { className: 'gz-field' },
            h('span', { className: 'gz-field-label' }, '增减'),
            h('input', {
              className: 'gz-input',
              type: 'number',
              min: -10,
              max: 10,
              step: 1,
              value: adjustDelta,
              'aria-label': '增减多少',
              onChange: (event) => setAdjustDelta(event.target.value),
            }),
          ),
          h(
            'div',
            { className: 'gz-field' },
            h('span', { className: 'gz-field-label' }, '原因'),
            h('input', {
              className: 'gz-input',
              type: 'text',
              value: adjustReason,
              placeholder: '必填，会记进变化历史',
              'aria-label': '调整原因',
              onChange: (event) => setAdjustReason(event.target.value),
            }),
          ),
          h(
            'div',
            { className: 'gz-actions' },
            h(Button, { tone: 'primary', disabled: adjustBusy === true, onClick: submitAdjust }, adjustBusy === true ? '提交中' : '提交'),
            h(Button, { onClick: () => setAdjustOpen(false) }, '取消'),
            h('span', { className: 'gz-muted' }, '走用户通道，单次最多正负十。'),
          ),
          adjustMessage === '' ? null : h(Banner, { tone: adjustFailed === true ? 'error' : 'ok' }, adjustMessage),
        )

        return h(
          Card,
          {
            title: '好感度',
            note: RANGE_TEXT + '，可手动调整。',
            action: h(Button, { onClick: () => setAdjustOpen(adjustOpen !== true) }, adjustOpen === true ? '收起' : '手动调整'),
          },
          adjustOpen === true ? adjustPanel : null,
          state.error ? h(Failure, { error: state.error, onRetry: state.reload }) : null,
          state.loading && state.data === null
            ? h(Loading, null)
            : h(
                'div',
                { className: 'gz-affection' },
                h(
                  'div',
                  { className: 'gz-affection-head' },
                  h('span', { className: 'gz-affection-label' }, '当前'),
                  h('span', { className: 'gz-affection-level' }, currentLabel),
                  maslow === '' ? null : h('span', { className: 'gz-affection-maslow' }, '需求层 ' + maslow),
                ),
                h(
                  'div',
                  { className: 'gz-affection-layout' },
                  h(
                    'div',
                    { className: 'gz-affection-levels' },
                    segments.map((segment) =>
                      h(
                        'span',
                        {
                          key: segment.name + segment.from,
                          className: segment.name === (current === null ? '' : current.name) ? 'gz-affection-lv is-current' : 'gz-affection-lv',
                          style: {
                            top: valueToY((segment.from + segment.to) / 2, AFFECTION_TRACK_TOP, AFFECTION_TRACK_HEIGHT) + 'px',
                          },
                          title: levelLabel(segment.name, segment.legacy),
                        },
                        levelLabel(segment.name, segment.legacy),
                      ),
                    ),
                  ),
                  h(
                    'div',
                    { className: 'gz-affection-bar-wrap' },
                    h(
                      'div',
                      { className: 'gz-affection-scale' },
                      marks.map((mark) =>
                        h(
                          'span',
                          { key: mark, style: { top: valueToY(mark, AFFECTION_TRACK_TOP, AFFECTION_TRACK_HEIGHT) + 'px' } },
                          String(mark),
                        ),
                      ),
                    ),
                    h(
                      'div',
                      { className: 'gz-affection-bar' },
                      dividers.map((mark) =>
                        h('div', {
                          key: 'div-' + mark,
                          className: 'gz-affection-div',
                          style: { top: valueToY(mark, AFFECTION_TRACK_TOP, AFFECTION_TRACK_HEIGHT) + 'px' },
                        }),
                      ),
                      h('div', { className: 'gz-affection-zero', style: { top: zeroY + 'px' } }),
                      marks.map((mark) =>
                        h('div', {
                          key: 'tick-' + mark,
                          className: 'gz-affection-tick',
                          style: { top: valueToY(mark, AFFECTION_TRACK_TOP, AFFECTION_TRACK_HEIGHT) + 'px' },
                        }),
                      ),
                      value >= 0
                        ? h('div', {
                            className: 'gz-affection-fill is-positive',
                            style: { top: valueY + 'px', height: zeroY - valueY + 'px' },
                          })
                        : h('div', {
                            className: 'gz-affection-fill is-negative',
                            style: { top: zeroY + 'px', height: valueY - zeroY + 'px' },
                          }),
                      h('span', { className: 'gz-affection-value', style: { top: valueY + 'px' } }, String(value)),
                    ),
                  ),
                ),
                h('h4', { className: 'gz-sub-title' }, '变化记录'),
                history.length === 0
                  ? h(Empty, { title: '还没有变化记录', note: '好感度一变，这里就会多一行。' })
                  : h(
                      'div',
                      { className: 'gz-affection-history' },
                      history.map((item, index) => {
                        const change = affectionDeltaOf(item)
                        const before = affectionBeforeOf(item)
                        const after = affectionAfterOf(item)
                        const reason = affectionReasonOf(item)
                        const source = AFFECTION_SOURCES[item.source] || text(item.source, '')
                        const range = before === null || after === null ? '' : before + ' 到 ' + after
                        return h(
                          'div',
                          { className: 'gz-affection-item', key: 'aff-' + index },
                          h(
                            'div',
                            { className: 'gz-affection-line' },
                            h('span', { className: 'gz-muted' }, formatTime(item.at)),
                            h(
                              'span',
                              { className: change !== null && change < 0 ? 'gz-affection-change is-down' : 'gz-affection-change' },
                              change === null ? '—' : (change > 0 ? '+' : '') + String(change),
                            ),
                            range === '' ? null : h('span', { className: 'gz-affection-range' }, range),
                            reason === '' ? null : h('span', { className: 'gz-affection-reason' }, reason),
                            source === '' ? null : h('span', { className: 'gz-affection-source' }, source),
                          ),
                        )
                      }),
                    ),
              ),
        )
      }

      // ── 记忆卡 ──────────────────────────────────────────────

      function CardRow({ card, onOpen }) {
        const summary = text(card.summary, '') || text(card.body, '').slice(0, 160)
        return h(
          'button',
          { className: 'gz-mcard', type: 'button', onClick: () => onOpen(card.id) },
          h(
            'span',
            { className: 'gz-mcard-head' },
            h('span', { className: 'gz-mcard-title' }, text(card.title, '#' + card.id)),
            h(LineChip, { line: card.line }),
            h('span', { className: 'gz-kind' }, KINDS[card.kind] || card.kind),
            h(ConfidenceBadge, { level: card.confidence }),
            card.layer === 'permanent' ? h('span', { className: 'gz-badge gz-badge-warn' }, '永久') : null,
          ),
          summary === '' ? null : h('span', { className: 'gz-mcard-summary' }, summary),
          h(
            'span',
            { className: 'gz-mcard-meta' },
            (Array.isArray(card.tags) ? card.tags : []).map((tag) => h('span', { className: 'gz-tag', key: tag }, tag)),
            h('span', { className: 'gz-badge' }, '层级 ' + (card.layer || '普通')),
            card.line === 'emotion'
              ? h('span', { className: 'gz-dot', title: '可提取度 ' + percent(card.retrievability) }, '● ' + percent(card.retrievability))
              : null,
            h('span', { className: 'gz-muted' }, formatTime(card.updated_at || card.created_at)),
          ),
        )
      }

      function CardDrawer({ id, onClose, onChanged }) {
        const state = useAsync(() => api.memoryCard(id), 'card:' + id)
        const [busy, setBusy] = useState('')
        const [message, setMessage] = useState('')
        const [failed, setFailed] = useState(false)
        const [lineDraft, setLineDraft] = useState(null)
        const [confirmRemove, setConfirmRemove] = useState(false)
        const detail = state.data
        const card = detail ? detail.card || detail : null
        const line = card ? card.line : null

        useEffect(() => {
          if (line !== null) setLineDraft(line)
        }, [line])

        const run = (label, action, done) => {
          if (busy !== '') return
          setBusy(label)
          setMessage('')
          setFailed(false)
          Promise.resolve()
            .then(action)
            .then(
              (result) => {
                setBusy('')
                setMessage(typeof result === 'string' ? result : label + '成功')
                if (typeof onChanged === 'function') onChanged()
                if (typeof done === 'function') done(result)
                else state.reload()
              },
              (error) => {
                setBusy('')
                setFailed(true)
                setMessage(explain(error))
              },
            )
        }

        const saveLine = () => {
          if (card === null || lineDraft === null || lineDraft === card.line) return
          run('分线', () => api.memoryUpdate(id, { line: lineDraft, reason: '面板调整分线' }))
        }

        const reviews = [
          ['useful', '有用'],
          ['wrong', '说错'],
          ['fix', '修正'],
          ['recall', '召回'],
        ]

        return h(
          'div',
          { className: 'gz-drawer-root' },
          h('div', { className: 'gz-drawer-mask', onClick: onClose }),
          h(
            'aside',
            { className: 'gz-drawer', role: 'dialog', 'aria-label': '记忆卡详情' },
            h(
              'div',
              { className: 'gz-drawer-head' },
              h('h3', { className: 'gz-drawer-title' }, card === null ? '载入中' : text(card.title, '#' + id)),
              h('button', { className: 'gz-drawer-close', type: 'button', onClick: onClose, 'aria-label': '关闭' }, '×'),
            ),
            state.error ? h(Failure, { error: state.error, onRetry: state.reload }) : null,
            state.loading && card === null ? h(Loading, null) : null,
            card === null
              ? null
              : h(
                  'div',
                  { className: 'gz-drawer-body' },
                  h(
                    'div',
                    { className: 'gz-mcard-meta' },
                    h(LineChip, { line: card.line }),
                    h('span', null, KINDS[card.kind] || card.kind),
                    h('span', null, STATUSES[card.status] || card.status),
                    card.layer === 'permanent' ? h('span', { className: 'gz-badge gz-badge-warn' }, '永久') : null,
                  ),
                  h('p', { className: 'gz-drawer-text' }, text(card.body, '（没有正文）')),
                  h(
                    'div',
                    { className: 'gz-drawer-line' },
                    h('span', { className: 'gz-muted' }, '分线'),
                    h(
                      'select',
                      {
                        className: 'gz-select',
                        value: lineDraft === null ? card.line : lineDraft,
                        'aria-label': '分线',
                        onChange: (event) => setLineDraft(event.target.value),
                      },
                      h('option', { value: 'emotion' }, '情感线'),
                      h('option', { value: 'work' }, '工作线'),
                    ),
                    h(Button, { disabled: busy !== '' || lineDraft === card.line, onClick: saveLine }, '保存分线'),
                  ),
                  h(
                    'div',
                    { className: 'gz-drawer-kv' },
                    card.line === 'emotion' ? h(KV, { label: '可提取度' }, percent(card.retrievability)) : null,
                    card.confidence ? h(KV, { label: '置信度' }, CONFIDENCES[card.confidence] || card.confidence) : null,
                    card.line === 'emotion' ? h(KV, { label: '稳定度' }, String(card.stability ?? '—') + ' 天') : null,
                    h(KV, { label: '复习次数' }, String(card.review_count ?? 0)),
                    h(KV, { label: '创建时间' }, formatTime(card.created_at)),
                    h(KV, { label: '最近复习' }, formatTime(card.last_review_at)),
                    card.archived_at ? h(KV, { label: '归档时间' }, formatTime(card.archived_at)) : null,
                    card.archive_reason ? h(KV, { label: '归档原因' }, REASONS[card.archive_reason] || card.archive_reason) : null,
                    card.trashed_at ? h(KV, { label: '进回收站' }, formatTime(card.trashed_at)) : null,
                    card.window ? h(KV, { label: '事件窗' }, card.window.label || '#' + card.window.id) : null,
                  ),
                  (Array.isArray(card.tags) ? card.tags : []).length === 0
                    ? null
                    : h(
                        'div',
                        { className: 'gz-mcard-meta' },
                        (Array.isArray(card.tags) ? card.tags : []).map((tag) => h('span', { className: 'gz-tag', key: tag }, tag)),
                      ),
                  h(
                    'div',
                    { className: 'gz-actions' },
                    card.status === 'active'
                      ? h(Button, { disabled: busy !== '', onClick: () => run('归档', () => api.memoryArchive(id, '面板手动归档'), onClose) }, '归档')
                      : null,
                    card.status === 'archived' || card.status === 'trashed'
                      ? h(Button, { tone: 'primary', disabled: busy !== '', onClick: () => run('恢复', () => api.memoryRestore(id)) }, '恢复')
                      : null,
                    card.status === 'active'
                      ? h(Button, { tone: 'danger', disabled: busy !== '', onClick: () => run('回收站', () => api.memoryTrash(id), onClose) }, '回收站')
                      : null,
                    card.status === 'trashed'
                      ? confirmRemove
                        ? [
                            h('span', { key: 'ask', className: 'gz-muted' }, '删了不能恢复，确定？'),
                            h(
                              Button,
                              { key: 'yes', tone: 'danger', disabled: busy !== '', onClick: () => run('彻底删除', () => api.memoryRemove(id), onClose) },
                              '确认彻底删除',
                            ),
                            h(Button, { key: 'no', onClick: () => setConfirmRemove(false) }, '取消'),
                          ]
                        : h(
                            Button,
                            { key: 'del', tone: 'danger', disabled: busy !== '', onClick: () => setConfirmRemove(true) },
                            '彻底删除',
                          )
                      : null,
                  ),
                  h(
                    'div',
                    { className: 'gz-drawer-reviews' },
                    h('span', { className: 'gz-muted' }, '复习反馈'),
                    reviews.map((row) =>
                      h(Button, { key: row[0], disabled: busy !== '', onClick: () => run('反馈', () => api.memoryReview(id, { kind: row[0], note: '面板操作' })) }, row[1]),
                    ),
                  ),
                  message === ''
                    ? null
                    : h(Banner, { tone: failed ? 'error' : 'ok' }, message),
                  h('h4', { className: 'gz-sub-title' }, '修订记录'),
                  Array.isArray(detail.revisions) && detail.revisions.length > 0
                    ? detail.revisions.map((rev) =>
                        h(
                          'p',
                          { className: 'gz-rev', key: rev.id },
                          formatTime(rev.at) + ' · ' + (FIELDS[rev.field] || rev.field) + ' · ' + (REVIEWS[rev.actor] || rev.actor || ''),
                          rev.reason ? ' · ' + rev.reason : '',
                          rev.new_value ? ' · 新值 ' + String(rev.new_value).slice(0, 120) : '',
                        ),
                      )
                    : h('p', { className: 'gz-muted' }, '还没有修订记录'),
                  h('h4', { className: 'gz-sub-title' }, '复习记录'),
                  Array.isArray(detail.reviews) && detail.reviews.length > 0
                    ? detail.reviews.map((entry, index) =>
                        h(
                          'p',
                          { className: 'gz-rev', key: 'rv' + index },
                          formatTime(entry.at) +
                            ' · ' +
                            (REVIEWS[entry.kind] || entry.kind) +
                            ' · 可提取度 ' +
                            percent(entry.retrievability) +
                            ' · 稳定度 ' +
                            String(entry.stability_before) +
                            ' → ' +
                            String(entry.stability_after),
                        ),
                      )
                    : h('p', { className: 'gz-muted' }, '还没有复习记录'),
                ),
          ),
        )
      }

      function CardsBlock({ onNotice }) {
        const [input, setInput] = useState('')
        const [filters, setFilters] = useState({ q: '', line: 'all', status: 'active', kind: '', layer: '' })
        const [cursor, setCursor] = useState('')
        const [stack, setStack] = useState([])
        const [activeId, setActiveId] = useState(null)
        const key = JSON.stringify(filters) + '|' + cursor
        const state = useAsync(
          () =>
            api.memoryCards(
              Object.assign({}, filters, { limit: PAGE_SIZE, cursor: cursor === '' ? undefined : cursor }),
            ),
          key,
        )
        const data = state.data
        const items = data !== null && data !== undefined && Array.isArray(data.items) ? data.items : []

        useEffect(() => {
          const value = input.trim()
          if (value === filters.q) return undefined
          const timer = setTimeout(() => {
            setFilters((prev) => Object.assign({}, prev, { q: value }))
            setCursor('')
            setStack([])
          }, 300)
          return () => clearTimeout(timer)
        }, [input, filters.q])

        const change = (field, value) => {
          setFilters((prev) => Object.assign({}, prev, { [field]: value }))
          setCursor('')
          setStack([])
        }

        const next = () => {
          if (data === null || data === undefined || !data.next_cursor) return
          setStack((prev) => prev.concat(cursor))
          setCursor(data.next_cursor)
        }

        const back = () => {
          if (stack.length === 0) return
          setCursor(stack[stack.length - 1])
          setStack((prev) => prev.slice(0, -1))
        }

        return h(
          'div',
          { className: 'gz-stack' },
          h(
            'div',
            { className: 'gz-toolbar' },
            h('input', {
              className: 'gz-search',
              type: 'search',
              value: input,
              placeholder: '搜索标题、正文、标签，两个字也能搜',
              'aria-label': '搜索记忆卡',
              onChange: (event) => setInput(event.target.value),
            }),
            h(Select, {
              label: '记忆线',
              value: filters.line,
              options: [['all', '全部线'], ['emotion', '情感线'], ['work', '工作线']],
              onChange: (value) => change('line', value),
            }),
            h(Select, {
              label: '状态',
              value: filters.status,
              options: [
                ['active', '活'],
                ['archived', '归档'],
                ['trashed', '回收站'],
                ['pending', '待审'],
                ['all', '全部状态'],
              ],
              onChange: (value) => change('status', value),
            }),
            h(Select, {
              label: '类型',
              value: filters.kind,
              options: [['', '全部类型']].concat(Object.keys(KINDS).map((one) => [one, KINDS[one]])),
              onChange: (value) => change('kind', value),
            }),
            h(Select, {
              label: '层级',
              value: filters.layer,
              options: [['', '全部层级'], ['normal', '普通'], ['faded', '已压'], ['permanent', '永久']],
              onChange: (value) => change('layer', value),
            }),
            h(Button, { onClick: state.reload, disabled: state.loading }, state.loading ? '查询中' : '刷新'),
          ),
          h(
            'div',
            { className: 'gz-list-head' },
            h('span', { className: 'gz-muted' }, state.loading ? '查询中' : '共 ' + count(data && data.total !== undefined ? data.total : items.length) + ' 条'),
            filters.q === '' ? null : h('span', { className: 'gz-badge gz-badge-accent' }, '搜索「' + filters.q + '」'),
            data && data.degraded === 'lexical_only'
              ? h('span', { className: 'gz-badge gz-badge-warn' }, '只走了词法召回')
              : null,
          ),
          state.error ? h(Failure, { error: state.error, onRetry: state.reload }) : null,
          state.loading && data === null ? h(Loading, null) : null,
          !state.loading && items.length === 0 && state.error === null
            ? h(Empty, {
                title: filters.q === '' ? '这个筛选下没有卡' : '没有搜到匹配的卡',
                note: filters.q === '' ? '换个条件再看。' : '换个词，或者两个字再试。',
              })
            : null,
          h(
            'div',
            { className: 'gz-mcards' },
            items.map((card) => h(CardRow, { key: card.id, card, onOpen: setActiveId })),
          ),
          h(
            'div',
            { className: 'gz-pager' },
            h(Button, { onClick: back, disabled: stack.length === 0 || state.loading }, '上一页'),
            h('span', { className: 'gz-muted' }, '第 ' + (stack.length + 1) + ' 页'),
            h(Button, { onClick: next, disabled: !data || !data.next_cursor || state.loading }, '下一页'),
          ),
          activeId === null
            ? null
            : h(CardDrawer, {
                id: activeId,
                onClose: () => setActiveId(null),
                onChanged: () => {
                  state.reload()
                  if (typeof onNotice === 'function') onNotice('已更新')
                },
              }),
        )
      }

      // ── 时间轴 ──────────────────────────────────────────────

      function TimelineBlock() {
        const [line, setLine] = useState('all')
        const state = useAsync(() => {
          const now = Math.floor(Date.now() / 1000)
          return api.memoryTimeline({ line, from: now - 90 * 86400, to: now + 90 * 86400 })
        }, 'timeline:' + line)
        const data = state.data || {}
        const windows = Array.isArray(data.windows) ? data.windows : []
        const days = Array.isArray(data.days) ? data.days : []

        return h(
          'div',
          { className: 'gz-stack' },
          h(
            'div',
            { className: 'gz-toolbar' },
            h(Select, {
              label: '记忆线',
              value: line,
              options: [['all', '全部线'], ['emotion', '情感线'], ['work', '工作线']],
              onChange: setLine,
            }),
            h(Button, { onClick: state.reload, disabled: state.loading }, state.loading ? '查询中' : '刷新'),
            h('span', { className: 'gz-muted' }, '默认最近九十天，事件窗按起止排'),
          ),
          state.error ? h(Failure, { error: state.error, onRetry: state.reload }) : null,
          state.loading && state.data === null ? h(Loading, null) : null,
          h('h4', { className: 'gz-sub-title' }, '事件窗'),
          windows.length === 0
            ? h(Empty, { title: '这段时间没有事件窗', note: '模型写入带时段的卡时会自动建窗。' })
            : h(
                'div',
                { className: 'gz-window-list' },
                windows.map((win) => {
                  const phase = phaseOf(win)
                  return h(
                    'div',
                    { className: 'gz-window gz-phase-' + phase, key: win.id },
                    h('span', { className: 'gz-window-label' }, text(win.label, '未命名')),
                    h('span', { className: 'gz-window-time' }, formatRange(win.starts_at, win.ends_at)),
                    h('span', { className: 'gz-badge' }, PHASES[phase]),
                    h('span', { className: 'gz-muted' }, windowCount(win) + ' 张卡'),
                    win.place ? h('span', { className: 'gz-muted' }, win.place) : null,
                  )
                }),
              ),
          h('h4', { className: 'gz-sub-title' }, '按天'),
          days.length === 0
            ? h(Empty, { title: '这段时间没有卡', note: '换一个记忆线再看。' })
            : h(
                'div',
                { className: 'gz-days' },
                days.map((day) =>
                  h(
                    'div',
                    { key: day.date },
                    h('h5', { className: 'gz-day-date' }, text(day.date, '—') + ' · ' + (Array.isArray(day.cards) ? day.cards.length : 0) + ' 张'),
                    (Array.isArray(day.cards) ? day.cards : []).map((card) =>
                      h(
                        'div',
                        { className: 'gz-day-card', key: card.id },
                        h('span', { className: 'gz-dot-mark gz-line-' + card.line }),
                        h('span', { className: 'gz-day-title' }, text(card.title, '#' + card.id)),
                        h('span', { className: 'gz-muted' }, STATUSES[card.status] || card.status),
                      ),
                    ),
                  ),
                ),
              ),
        )
      }

      // ── 归档 ────────────────────────────────────────────────

      function ArchiveBlock({ onNotice }) {
        const [status, setStatus] = useState('archived')
        const [confirmId, setConfirmId] = useState(null)
        const [cursor, setCursor] = useState('')
        const [stack, setStack] = useState([])
        const [busy, setBusy] = useState('')
        const state = useAsync(
          () => api.memoryCards({ status, limit: PAGE_SIZE, cursor: cursor === '' ? undefined : cursor, sort: 'recent' }),
          status + '|' + cursor,
        )
        const data = state.data
        const items = data !== null && data !== undefined && Array.isArray(data.items) ? data.items : []

        const changeStatus = (value) => {
          setStatus(value)
          setCursor('')
          setStack([])
        }

        const restore = (card) => {
          if (busy !== '') return
          setBusy('restore:' + card.id)
          api.memoryRestore(card.id).then(
            (result) => {
              setBusy('')
              let line = '已恢复「' + text(card.title, '#' + card.id) + '」'
              if (result && result.window_closed) line += '。挂的窗口已经结束，需要重新挂一次'
              if (typeof onNotice === 'function') onNotice(line)
              state.reload()
            },
            (error) => {
              setBusy('')
              if (typeof onNotice === 'function') onNotice('恢复失败，' + explain(error))
            },
          )
        }

        const remove = (card) => {
          if (busy !== '') return
          setBusy('remove:' + card.id)
          api.memoryRemove(card.id).then(
            () => {
              setBusy('')
              if (typeof onNotice === 'function') onNotice('已彻底删除')
              state.reload()
            },
            (error) => {
              setBusy('')
              if (typeof onNotice === 'function') onNotice('删除失败，' + explain(error))
            },
          )
        }

        return h(
          'div',
          { className: 'gz-stack' },
          h(
            'div',
            { className: 'gz-toolbar' },
            h(Select, {
              label: '区块',
              value: status,
              options: [['archived', '归档区'], ['trashed', '回收站']],
              onChange: changeStatus,
            }),
            h(Button, { onClick: state.reload, disabled: state.loading }, state.loading ? '查询中' : '刷新'),
            h(
              'span',
              { className: 'gz-muted' },
              status === 'archived' ? '归档只改状态位，恢复后稳定度回到初始值。' : '彻底删除要二次确认，删了不能恢复。',
            ),
          ),
          h(
            'div',
            { className: 'gz-list-head' },
            h('span', { className: 'gz-muted' }, state.loading ? '载入中' : '共 ' + count(data && data.total !== undefined ? data.total : items.length) + ' 条'),
          ),
          state.error ? h(Failure, { error: state.error, onRetry: state.reload }) : null,
          !state.loading && items.length === 0 ? h(Empty, { title: status === 'archived' ? '归档区是空的' : '回收站是空的', note: '换个区块看看。' }) : null,
          h(
            'div',
            { className: 'gz-mcards' },
            items.map((card) =>
              h(
                'div',
                { className: 'gz-mcard is-static', key: card.id },
                h(
                  'span',
                  { className: 'gz-mcard-head' },
                  h('span', { className: 'gz-mcard-title' }, text(card.title, '#' + card.id)),
                  h(LineChip, { line: card.line }),
                  h('span', { className: 'gz-kind' }, KINDS[card.kind] || card.kind),
                ),
                h('span', { className: 'gz-mcard-summary' }, text(card.summary, '')),
                h(
                  'span',
                  { className: 'gz-mcard-meta' },
                  status === 'archived'
                    ? h('span', null, '归档于 ' + formatTime(card.archived_at) + ' · ' + (REASONS[card.archive_reason] || card.archive_reason || '未注明'))
                    : h('span', null, '进回收站于 ' + formatTime(card.trashed_at)),
                  h('span', { className: 'gz-actions' },
                    h(Button, { tone: 'primary', disabled: busy !== '', onClick: () => restore(card) }, '恢复'),
                    status === 'trashed'
                      ? confirmId === card.id
                        ? h(Button, { tone: 'danger', disabled: busy !== '', onClick: () => remove(card) }, '确认删除')
                        : h(Button, { tone: 'danger', disabled: busy !== '', onClick: () => setConfirmId(card.id) }, '彻底删除')
                      : null,
                  ),
                ),
              ),
            ),
          ),
          h(
            'div',
            { className: 'gz-pager' },
            h(Button, { onClick: () => { if (stack.length === 0) return; setCursor(stack[stack.length - 1]); setStack((prev) => prev.slice(0, -1)) }, disabled: stack.length === 0 || state.loading }, '上一页'),
            h('span', { className: 'gz-muted' }, '第 ' + (stack.length + 1) + ' 页'),
            h(Button, { onClick: () => { if (!data || !data.next_cursor) return; setStack((prev) => prev.concat(cursor)); setCursor(data.next_cursor) }, disabled: !data || !data.next_cursor || state.loading }, '下一页'),
          ),
        )
      }

      // ── 矛盾 ────────────────────────────────────────────────

      function ConflictsBlock() {
        const state = useAsync(() => api.memoryConflicts({ limit: 30 }), 'conflicts')
        const [pairs, setPairs] = useState({})
        const data = state.data
        const items = Array.isArray(data) ? data : data && Array.isArray(data.items) ? data.items : []

        const loadPair = (pair, key) => {
          if (pairs[key]) return
          setPairs((prev) => (prev[key] ? prev : Object.assign({}, prev, { [key]: { loading: true } })))
          Promise.all([api.memoryCard(pair.a.id), api.memoryCard(pair.b.id)]).then(
            (results) => {
              const first = results[0] && results[0].card ? results[0].card : results[0]
              const second = results[1] && results[1].card ? results[1].card : results[1]
              setPairs((prev) => Object.assign({}, prev, { [key]: { loading: false, a: first, b: second } }))
            },
            (error) => {
              setPairs((prev) => Object.assign({}, prev, { [key]: { loading: false, error: explain(error) } }))
            },
          )
        }

        return h(
          'div',
          { className: 'gz-stack' },
          h(
            'div',
            { className: 'gz-toolbar' },
            h(Button, { onClick: state.reload, disabled: state.loading }, state.loading ? '计算中' : '刷新'),
            h('span', { className: 'gz-muted' }, state.loading ? '计算中' : '共 ' + count(data && data.total !== undefined ? data.total : items.length) + ' 对候选'),
            h('span', { className: 'gz-muted' }, '相似度落在三成到七成之间，只列候选，不做判定'),
          ),
          state.error ? h(Failure, { error: state.error, onRetry: state.reload }) : null,
          !state.loading && items.length === 0 ? h(Empty, { title: '没有处在中间区间的卡对', note: '太像的已经合并，太不像的不必看。' }) : null,
          h(
            'div',
            { className: 'gz-conflict-list' },
            items.map((pair, index) => {
              const key = index + ':' + pair.a.id + ':' + pair.b.id
              const detail = pairs[key]
              return h(
                'details',
                {
                  className: 'gz-conflict',
                  key,
                  onToggle: (event) => {
                    if (event.currentTarget.open) loadPair(pair, key)
                  },
                },
                h(
                  'summary',
                  { className: 'gz-conflict-summary' },
                  h('span', { className: 'gz-conflict-side' }, h(LineChip, { line: pair.a.line }), h('span', { className: 'gz-conflict-title' }, text(pair.a.title, '#' + pair.a.id))),
                  h('span', { className: 'gz-conflict-arrow' }, '↔'),
                  h('span', { className: 'gz-conflict-side' }, h(LineChip, { line: pair.b.line }), h('span', { className: 'gz-conflict-title' }, text(pair.b.title, '#' + pair.b.id))),
                  h('span', { className: 'gz-similarity' }, '相似度 ' + percent(pair.similarity)),
                ),
                h(
                  'div',
                  { className: 'gz-conflict-body' },
                  detail && detail.loading ? h(Loading, { label: '载入两张卡的正文' }) : null,
                  detail && detail.error ? h(Banner, { tone: 'error' }, detail.error) : null,
                  detail && !detail.loading && !detail.error
                    ? h(
                        'div',
                        { className: 'gz-conflict-pair' },
                        [['a', detail.a, pair.a], ['b', detail.b, pair.b]].map((entry) =>
                          h(
                            'div',
                            { className: 'gz-conflict-card', key: entry[0] },
                            h(
                              'div',
                              { className: 'gz-mcard-meta' },
                              h(LineChip, { line: entry[1].line }),
                              h('span', null, KINDS[entry[1].kind] || entry[1].kind),
                              h(ConfidenceBadge, { level: entry[1].confidence }),
                            ),
                            h('h5', { className: 'gz-conflict-cardtitle' }, text(entry[1].title, entry[2].title)),
                            h('p', { className: 'gz-conflict-text' }, text(entry[1].body, '（没有正文）')),
                          ),
                        ),
                      )
                    : null,
                ),
              )
            }),
          ),
        )
      }

      // ── 日志 ────────────────────────────────────────────────

      function LogsBlock() {
        const [action, setAction] = useState('')
        const [actions, setActions] = useState([])
        const state = useAsync(() => api.memoryLogs({ limit: 100, action: action === '' ? undefined : action }), 'logs:' + action)
        const data = state.data
        const items = Array.isArray(data) ? data : data && Array.isArray(data.items) ? data.items : []

        useEffect(() => {
          if (!Array.isArray(items) || items.length === 0) return
          setActions((prev) => {
            const seen = new Set(prev)
            let changed = false
            for (const item of items) {
              const value = item && item.action ? String(item.action) : ''
              if (value && !seen.has(value)) {
                seen.add(value)
                changed = true
              }
            }
            return changed ? Array.from(seen).sort() : prev
          })
        }, [state.data])

        return h(
          'div',
          { className: 'gz-stack' },
          h(
            'div',
            { className: 'gz-toolbar' },
            h(Select, {
              label: '动作',
              value: action,
              options: [['', '全部动作']].concat(
                Array.from(new Set(['write', 'search', 'review', 'archive', 'window', 'window_cancel', 'trash', 'restore'].concat(actions)))
                  .sort()
                  .map((one) => [one, LOG_ACTIONS[one] || one]),
              ),
              onChange: setAction,
            }),
            h(Button, { onClick: state.reload, disabled: state.loading }, state.loading ? '查询中' : '刷新'),
            h('span', { className: 'gz-muted' }, state.loading ? '查询中' : '共 ' + items.length + ' 条'),
          ),
          state.error ? h(Failure, { error: state.error, onRetry: state.reload }) : null,
          !state.loading && items.length === 0 ? h(Empty, { title: action === '' ? '还没有日志' : '这个动作下还没有日志', note: '换一个动作看看。' }) : null,
          h(
            'div',
            { className: 'gz-log-list' },
            splitLogBlocks(items).map((block) => {
              if (block.type === 'search') {
                const total = block.count !== undefined ? block.count : block.items.reduce((sum, item) => sum + (Number(item.count) || 1), 0)
                const failed = block.items.some((item) => isLogFailure(item.result))
                const range = [formatTime(block.items[block.items.length - 1].at), block.items.length > 1 ? formatTime(block.items[0].at) : ''].filter(Boolean).join(' 至 ')
                return h(
                  'details',
                  { className: failed ? 'gz-log gz-log-group is-fail' : 'gz-log gz-log-group', key: 'search-' + block.items[0].id },
                  h(
                    'summary',
                    { className: 'gz-log-head' },
                    h('span', { className: 'gz-log-time' }, range),
                    h('span', { className: 'gz-log-action' }, '本轮检索 ' + total + ' 次'),
                    h('span', { className: failed ? 'gz-log-result is-fail' : 'gz-log-result' }, failed ? '有失败' : '检索'),
                    h('span', { className: 'gz-log-target' }, '点开看查询词与命中数'),
                  ),
                  h(
                    'div',
                    { className: 'gz-log-children' },
                    block.items.map((item) => {
                      const query = logQueryOf(item)
                      const hits = logHitsOf(item)
                      const meta = [hits === '' ? '' : '命中 ' + hits + ' 条', item.detail || '', item.session ? '会话 ' + item.session : ''].filter(Boolean).join(' · ')
                      return h(
                        'div',
                        { className: isLogFailure(item.result) ? 'gz-log-child is-fail' : 'gz-log-child', key: item.id },
                        h('span', { className: 'gz-log-time' }, formatTime(item.at)),
                        h('span', { className: 'gz-log-query' }, query === '' ? '未记录查询词' : query),
                        h('span', { className: 'gz-log-detail' }, meta),
                      )
                    }),
                  ),
                )
              }
              const item = block.item
              const failed = isLogFailure(item.result)
              const meta = [item.detail, item.session ? '会话 ' + item.session : ''].filter(Boolean).join(' · ')
              return h(
                'div',
                { className: failed ? 'gz-log is-fail' : 'gz-log', key: item.id },
                h(
                  'div',
                  { className: 'gz-log-head' },
                  h('span', { className: 'gz-log-time' }, formatTime(item.at)),
                  h('span', { className: 'gz-log-action' }, LOG_ACTIONS[item.action] || item.action || '—'),
                  h('span', { className: failed ? 'gz-log-result is-fail' : 'gz-log-result' }, item.result || '—'),
                  item.target ? h('span', { className: 'gz-log-target' }, item.target) : null,
                ),
                meta === '' ? null : h('p', { className: 'gz-log-detail' }, meta),
              )
            }),
          ),
        )
      }

      // ── 事件窗 ──────────────────────────────────────────────

      function WindowsBlock() {
        const state = useAsync(() => api.memoryWindows({ limit: 40 }), 'windows')
        const [busy, setBusy] = useState('')
        const [editing, setEditing] = useState(null)
        const [form, setForm] = useState({ label: '', starts: '', ends: '', place: '' })
        const [message, setMessage] = useState('')
        const [failed, setFailed] = useState(false)
        const [confirmCancel, setConfirmCancel] = useState(null)
        const data = state.data
        const items = data && Array.isArray(data.items) ? data.items : Array.isArray(data) ? data : []

        const run = (key, task, after) => {
          if (busy !== '') return
          setBusy(key)
          setMessage('')
          setFailed(false)
          Promise.resolve()
            .then(task)
            .then(
              (result) => {
                setBusy('')
                setMessage(typeof result === 'string' ? result : '已保存')
                if (typeof after === 'function') after()
                state.reload()
              },
              (error) => {
                setBusy('')
                setFailed(true)
                setMessage(explain(error))
              },
            )
        }

        const startEdit = (win) => {
          setEditing(editing === win.id ? null : win.id)
          setConfirmCancel(null)
          setForm({
            label: text(win.label, ''),
            starts: datetimeLocal(win.starts_at),
            ends: datetimeLocal(win.ends_at),
            place: text(win.place, ''),
          })
          setMessage('')
        }

        const save = (win) => {
          const starts = isoFromLocal(form.starts)
          const ends = isoFromLocal(form.ends)
          if (starts === null || ends === null) {
            setFailed(true)
            setMessage('起止时间都要填')
            return
          }
          if (new Date(ends).getTime() <= new Date(starts).getTime()) {
            setFailed(true)
            setMessage('结束要晚于开始')
            return
          }
          run(
            'save:' + win.id,
            () =>
              api.memoryWindowUpdate(win.id, {
                label: form.label,
                starts_at: starts,
                ends_at: ends,
                place: form.place,
                confidence: 'confirmed',
              }),
            () => setEditing(null),
          )
        }

        const field = (key, placeholder, type) =>
          h('input', {
            className: 'gz-input',
            type: type || 'text',
            value: form[key],
            placeholder,
            'aria-label': placeholder,
            onChange: (event) => setForm((prev) => Object.assign({}, prev, { [key]: event.target.value })),
          })

        return h(
          'div',
          { className: 'gz-stack' },
          h(
            'div',
            { className: 'gz-toolbar' },
            h(Button, { onClick: state.reload, disabled: state.loading }, state.loading ? '查询中' : '刷新'),
            h('span', { className: 'gz-muted' }, '窗口内相关卡提权，关窗后按类型分流。改过的窗口把握记成确认。'),
          ),
          state.error ? h(Failure, { error: state.error, onRetry: state.reload }) : null,
          state.loading && data === null ? h(Loading, null) : null,
          !state.loading && items.length === 0 ? h(Empty, { title: '还没有事件窗', note: '模型写入带时段的卡时会自动建窗。' }) : null,
          message === '' ? null : h(Banner, { tone: failed ? 'error' : 'ok' }, message),
          items.length === 0
            ? null
            : h(
                'table',
                { className: 'gz-table' },
                h('thead', null, h('tr', null, ['事件', '起止', '状态', '把握', '卡', '操作'].map((one) => h('th', { key: one }, one)))),
                h(
                  'tbody',
                  null,
                  items.map((win) => {
                    const phase = phaseOf(win)
                    const open = win.status !== 'closed' && win.status !== 'cancelled'
                    const isEditing = editing === win.id
                    return [
                      h(
                        'tr',
                        { key: 'row-' + win.id },
                        h('td', null, text(win.label, '未命名'), win.place ? h('div', { className: 'gz-muted' }, win.place) : null),
                        h('td', null, formatRange(win.starts_at, win.ends_at)),
                        h(
                          'td',
                          null,
                          h(
                            'span',
                            { className: 'gz-badge' },
                            win.status === 'cancelled' ? '已取消' : win.status === 'closed' ? '已关窗' : PHASES[phase] || '—',
                          ),
                        ),
                        h('td', null, text(win.confidence, '—')),
                        h('td', null, windowCount(win)),
                        h(
                          'td',
                          null,
                          h(
                            'div',
                            { className: 'gz-actions' },
                            h(Button, { onClick: () => startEdit(win) }, isEditing ? '收起' : '改时间'),
                            open
                              ? h(
                                  Button,
                                  {
                                    disabled: busy !== '',
                                    onClick: () => run('close:' + win.id, () => api.memoryWindowClose(win.id), () => setEditing(null)),
                                  },
                                  '关闭',
                                )
                              : null,
                            open
                              ? confirmCancel === win.id
                                ? h(
                                    Button,
                                    {
                                      tone: 'danger',
                                      disabled: busy !== '',
                                      onClick: () =>
                                        run('cancel:' + win.id, () => api.memoryWindowCancel(win.id, '面板取消'), () => setConfirmCancel(null)),
                                    },
                                    '确认取消',
                                  )
                                : h(Button, { tone: 'danger', onClick: () => setConfirmCancel(win.id) }, '取消')
                              : null,
                          ),
                        ),
                      ),
                      isEditing
                        ? h(
                            'tr',
                            { key: 'edit-' + win.id },
                            h(
                              'td',
                              { colSpan: 6 },
                              h(
                                'div',
                                { className: 'gz-edit-row' },
                                field('label', '事件标签'),
                                field('starts', '开始时间', 'datetime-local'),
                                field('ends', '结束时间', 'datetime-local'),
                                field('place', '地点'),
                                h(Button, { tone: 'primary', disabled: busy !== '', onClick: () => save(win) }, busy === 'save:' + win.id ? '保存中' : '保存'),
                                h(Button, { onClick: () => setEditing(null) }, '取消'),
                              ),
                            ),
                          )
                        : null,
                    ]
                  }),
                ),
              ),
        )
      }

      // ── 记忆设置 ────────────────────────────────────────────

      /**
       * 面板参数表。分组、默认值、范围都写在这里，界面照它渲染。
       * 参数名与后端一致，界面只负责把值改好、把改过的键交上去。
       */
      const SETTING_GROUPS = [
        {
          key: 'decay',
          label: '衰减',
          items: [
            { key: 'emotionInitialStability', label: '情感线基准稳定度', unit: '天', type: 'number', fallback: 30, range: '1 到 365' },
            { key: 'reviewGain', label: '复习倍增系数', type: 'number', fallback: 1.5, range: '0.5 到 4' },
            { key: 'archiveThreshold', label: '归档阈值', type: 'number', fallback: 0.21, range: '0 到 0.8' },
            { key: 'graceDays', label: '经历类宽限', unit: '天', type: 'number', fallback: 7, range: '3 到 7，整数' },
            { key: 'dailyGraceDays', label: '日常类宽限', unit: '天', type: 'number', fallback: 3, range: '1 到 30，整数' },
            { key: 'stabilityMax', label: '稳定度上限', unit: '天', type: 'number', fallback: 365, range: '30 到 3650' },
            { key: 'defaultStateTtlHours', label: '状态卡存活', unit: '小时', type: 'number', fallback: 72, range: '6 到 720' },
          ],
        },
        {
          key: 'search',
          label: '检索',
          items: [
            { key: 'candidates', label: '词法召回候选数', type: 'number', fallback: 50, range: '10 到 200，整数' },
            { key: 'topK', label: '默认返回条数', type: 'number', fallback: 8, range: '1 到 20，整数' },
            { key: 'recallReviewShare', label: '检索折合复习', type: 'number', fallback: 1 / 30, range: '0 到 1' },
            {
              key: 'lineDefault',
              label: '默认记忆线',
              type: 'select',
              fallback: 'all',
              options: [['all', '全部'], ['emotion', '情感线'], ['work', '工作线']],
              range: '三选一',
            },
            {
              key: 'unigramScope',
              label: '单字索引范围',
              type: 'select',
              fallback: 'all',
              options: [['all', '全文'], ['title', '只进标题']],
              range: '二选一',
            },
          ],
        },
        {
          key: 'vector',
          label: '向量',
          noticeWhen: { key: 'embeddingProvider', value: 'none', text: '没填模型时走纯词法。' },
          items: [
            {
              key: 'embeddingProvider',
              label: '向量来源',
              type: 'select',
              fallback: 'none',
              options: [['none', '不走向量'], ['ollama', 'ollama']],
              range: '二选一',
            },
            {
              key: 'embeddingModel',
              label: '向量模型',
              type: 'text',
              fallback: '',
              placeholder: '如 bge-m3',
              range: '留空走纯词法',
              dependsOn: { key: 'embeddingProvider', value: 'none' },
            },
            {
              key: 'embeddingBaseURL',
              label: '向量接口地址',
              type: 'text',
              fallback: 'http://127.0.0.1:11434',
              range: '本机地址即可',
              dependsOn: { key: 'embeddingProvider', value: 'none' },
            },
            {
              key: 'embeddingWeight',
              label: '向量权重',
              type: 'number',
              fallback: 0.4,
              range: '0 到 1',
              dependsOn: { key: 'embeddingProvider', value: 'none' },
            },
            {
              key: 'embeddingMinScore',
              label: '向量最低分',
              type: 'number',
              fallback: 0.35,
              range: '0 到 1',
              dependsOn: { key: 'embeddingProvider', value: 'none' },
            },
          ],
        },
        {
          key: 'rerank',
          label: '重排',
          noticeWhen: { key: 'rerankProvider', value: 'none', text: '没填地址时不做重排。' },
          items: [
            {
              key: 'rerankProvider',
              label: '重排来源',
              type: 'select',
              fallback: 'none',
              options: [['none', '不重排'], ['http', 'http 服务']],
              range: '二选一',
            },
            {
              key: 'rerankModel',
              label: '重排模型',
              type: 'text',
              fallback: '',
              placeholder: '可留空',
              range: '留空用服务端默认',
              dependsOn: { key: 'rerankProvider', value: 'none' },
            },
            {
              key: 'rerankBaseURL',
              label: '重排接口地址',
              type: 'text',
              fallback: '',
              placeholder: 'http://127.0.0.1:8081',
              range: '本机地址即可',
              dependsOn: { key: 'rerankProvider', value: 'none' },
            },
            {
              key: 'rerankTopN',
              label: '重排候选条数',
              type: 'number',
              fallback: 10,
              range: '1 到 50，整数',
              dependsOn: { key: 'rerankProvider', value: 'none' },
            },
            {
              key: 'rerankMinScore',
              label: '重排最低分',
              type: 'number',
              fallback: 0.1,
              range: '0 到 1',
              dependsOn: { key: 'rerankProvider', value: 'none' },
            },
          ],
        },
        {
          key: 'write',
          label: '写入',
          items: [
            { key: 'auditMode', label: '写入审计', type: 'select', fallback: 'none', options: [['none', '直接写'], ['all', '先进待审']], range: '二选一' },
            { key: 'injectPersona', label: '注入人设片段', type: 'boolean', fallback: false, range: '开或关' },
          ],
        },
        {
          key: 'backup',
          label: '备份',
          items: [
            { key: 'backupRetentionDays', label: '备份保留', unit: '天', type: 'number', fallback: 14, range: '1 到 365，整数' },
            { key: 'scanIntervalDays', label: '清扫与合并周期', unit: '天', type: 'number', fallback: 30, range: '1 到 365，整数' },
          ],
        },
        {
          key: 'affection',
          label: '好感',
          hint: '月份填 0 表示生日不生效。',
          items: [
            { key: 'birthdayMonth', label: '生日月份', type: 'number', fallback: 0, range: '0 到 12，整数' },
            { key: 'birthdayDay', label: '生日日期', type: 'number', fallback: 0, range: '0 到 31，整数' },
            { key: 'birthdayBonus', label: '生日加分', type: 'number', fallback: 5, range: '0 到 10' },
            {
              key: 'affectionLevels',
              label: '档位文案',
              type: 'textarea',
              wide: true,
              fallback: '',
              hint: '留空用内置文案',
              placeholder: '{"审美":{"name":"审美","need":"…","tone":{"主动程度":"…"}}}',
            },
          ],
        },
        {
          key: 'mood',
          label: '心情',
          items: [
            {
              key: 'moodWords',
              label: '心情词表',
              type: 'textarea',
              wide: true,
              fallback: '',
              hint: '留空用内置文案',
              placeholder: '[{"key":"excited","name":"兴奋","x":0.8,"y":0.88}]',
            },
          ],
        },
        {
          key: 'other',
          label: '其它',
          items: [],
        },
      ]

      function SettingsBlock() {
        const state = useAsync(() => api.settings(), 'memory-settings')
        const [draft, setDraft] = useState(null)
        const [busy, setBusy] = useState(false)
        const [message, setMessage] = useState('')
        const [failed, setFailed] = useState(false)

        const data = state.data
        const raw = (() => {
          if (data === null || data === undefined) return {}
          const merged = {}
          if (data.memory !== null && data.memory !== undefined && typeof data.memory === 'object') {
            Object.assign(merged, data.memory)
          }
          if (data.affection !== null && data.affection !== undefined && typeof data.affection === 'object') {
            Object.assign(merged, data.affection)
          }
          return Object.keys(merged).length > 0 ? merged : data
        })()
        const values = draft !== null ? draft : raw
        const known = new Set()
        for (const group of SETTING_GROUPS) {
          for (const item of group.items) known.add(item.key)
        }
        const extraKeys = Object.keys(raw).filter((key) => !known.has(key) && typeof raw[key] !== 'object')

        const setValue = (key, next) => {
          setDraft(Object.assign({}, values, { [key]: next }))
          setMessage('')
          setFailed(false)
        }

        const save = () => {
          if (busy) return
          const changed = {}
          for (const key of Object.keys(values)) {
            if (!Object.is(values[key], raw[key])) changed[key] = values[key]
          }
          if (Object.keys(changed).length === 0) {
            setFailed(false)
            setMessage('没有改动')
            return
          }
          setBusy(true)
          setMessage('')
          setFailed(false)
          api.saveSettings(changed).then(
            () => {
              setBusy(false)
              setDraft(null)
              setMessage('已保存')
              state.reload()
            },
            (error) => {
              setBusy(false)
              setFailed(true)
              setMessage(error !== null && error !== undefined && error.message ? error.message : '保存失败')
            },
          )
        }

        const restoreDefaults = () => {
          const next = Object.assign({}, values)
          for (const group of SETTING_GROUPS) {
            for (const item of group.items) next[item.key] = item.fallback
          }
          setDraft(next)
          setFailed(false)
          setMessage('已填回默认值，点保存生效')
        }

        const control = (item, disabled) => {
          const current = values[item.key]
          if (item.type === 'boolean') {
            const on = current === true
            return h(
              'label',
              { className: 'gz-setting-toggle' },
              h('input', {
                type: 'checkbox',
                checked: on,
                disabled: disabled === true,
                onChange: (event) => setValue(item.key, event.target.checked),
              }),
              h('span', null, on ? '开' : '关'),
            )
          }
          if (item.type === 'select') {
            const list = Array.isArray(item.options) ? item.options : []
            return h(
              'select',
              {
                className: 'gz-select',
                value: current === undefined || current === null ? item.fallback : String(current),
                'aria-label': item.label,
                disabled: disabled === true,
                onChange: (event) => setValue(item.key, event.target.value),
              },
              list.map((row) => h('option', { key: row[0], value: row[0] }, row[1])),
            )
          }
          if (item.type === 'textarea') {
            const shown =
              current === undefined || current === null
                ? ''
                : typeof current === 'string'
                  ? current
                  : (() => {
                      try {
                        return JSON.stringify(current, null, 2)
                      } catch (error) {
                        return ''
                      }
                    })()
            return h('textarea', {
              className: 'gz-textarea',
              rows: 6,
              value: shown,
              placeholder: item.placeholder,
              'aria-label': item.label,
              disabled: disabled === true,
              onChange: (event) => setValue(item.key, event.target.value),
            })
          }
          if (item.type === 'text') {
            return h('input', {
              className: 'gz-input',
              type: 'text',
              value: current === undefined || current === null ? '' : String(current),
              placeholder: item.placeholder,
              'aria-label': item.label,
              disabled: disabled === true,
              onChange: (event) => setValue(item.key, event.target.value),
            })
          }
          const step = String(item.range).indexOf('整数') >= 0 ? '1' : 'any'
          return h('input', {
            className: 'gz-input',
            type: 'number',
            step,
            value: current === undefined || current === null ? '' : String(current),
            placeholder: item.placeholder,
            'aria-label': item.label,
            disabled: disabled === true,
            onChange: (event) => {
              const typed = event.target.value
              if (typed === '') {
                setValue(item.key, '')
                return
              }
              const number = Number(typed)
              setValue(item.key, Number.isFinite(number) ? number : typed)
            },
          })
        }

        const groupCard = (group) => {
          const items =
            group.key !== 'other'
              ? group.items
              : extraKeys.map((key) => ({
                  key,
                  label: key,
                  type: typeof raw[key] === 'boolean' ? 'boolean' : typeof raw[key] === 'number' ? 'number' : 'text',
                  fallback: raw[key],
                  range: '后端回的自定义项',
                }))
          if (items.length === 0) return null
          /** 依赖项没选对时这一行置灰，值不变。 */
          const disabledOf = (item) =>
            item.dependsOn !== undefined &&
            item.dependsOn !== null &&
            String(values[item.dependsOn.key]) === String(item.dependsOn.value)
          const notice =
            group.noticeWhen !== undefined && group.noticeWhen !== null && String(values[group.noticeWhen.key]) === String(group.noticeWhen.value)
              ? group.noticeWhen.text
              : ''
          const hint = typeof group.hint === 'string' ? group.hint : ''
          return h(
            Card,
            { key: group.key, title: group.label },
            h(
              'div',
              { className: 'gz-settings' },
              items.map((item) => {
                const disabled = disabledOf(item)
                const fallbackText =
                  item.fallback === '' || item.fallback === null || item.fallback === undefined ? '留空' : String(item.fallback)
                if (item.wide === true) {
                  return h(
                    'div',
                    { key: item.key, className: 'gz-setting is-wide' },
                    h('span', { className: 'gz-setting-name' }, item.label),
                    control(item, disabled),
                    h(
                      'span',
                      { className: 'gz-setting-hint' },
                      item.hint !== undefined && item.hint !== null ? item.hint : '默认 ' + fallbackText + '，范围 ' + item.range,
                    ),
                  )
                }
                return h(
                  'div',
                  { key: item.key, className: disabled ? 'gz-setting is-disabled' : 'gz-setting' },
                  h(
                    'span',
                    { className: 'gz-setting-name' },
                    item.label,
                    item.unit ? h('span', { className: 'gz-muted' }, '（' + item.unit + '）') : null,
                  ),
                  control(item, disabled),
                  h('span', { className: 'gz-setting-hint' }, '默认 ' + fallbackText + '，范围 ' + item.range),
                )
              }),
            ),
            hint === '' ? null : h('p', { className: 'gz-setting-notice' }, hint),
            notice === '' ? null : h('p', { className: 'gz-setting-notice' }, notice),
          )
        }

        return h(
          'div',
          { className: 'gz-stack' },
          h(
            'div',
            { className: 'gz-toolbar' },
            h(Button, { tone: 'primary', onClick: save, disabled: busy || state.loading }, busy ? '保存中' : '保存'),
            h(Button, { onClick: restoreDefaults, disabled: busy }, '恢复默认'),
            h(Button, { onClick: state.reload, disabled: busy || state.loading }, '重新读取'),
            h('span', { className: 'gz-muted' }, '只提交改过的键，保存成功后数值从这里重读。'),
          ),
          state.error ? h(Failure, { error: state.error, onRetry: state.reload }) : null,
          state.loading && data === null ? h(Loading, null) : null,
          message === '' ? null : h(Banner, { tone: failed ? 'error' : 'ok' }, message),
          h('div', { className: 'gz-stack' }, SETTING_GROUPS.map(groupCard)),
        )
      }

      // ── 导出导入 ────────────────────────────────────────────

      function TransferBlock({ onNotice }) {
        const [busy, setBusy] = useState('')
        const [message, setMessage] = useState('')
        const [failed, setFailed] = useState(false)
        const fileRef = useRef(null)

        const say = (textValue, isFailed) => {
          setMessage(textValue)
          setFailed(isFailed === true)
          if (typeof onNotice === 'function') onNotice(textValue)
        }

        const doExport = () => {
          if (busy !== '') return
          setBusy('export')
          api
            .memoryExport()
            .then((data) => {
              const body = JSON.stringify(data, null, 2)
              const blob = new Blob([body], { type: 'application/json;charset=utf-8' })
              const url = URL.createObjectURL(blob)
              const anchor = document.createElement('a')
              anchor.href = url
              anchor.download = 'guizang-memory-' + dateKeyOf(new Date()) + '.json'
              anchor.style.display = 'none'
              document.body.appendChild(anchor)
              anchor.click()
              document.body.removeChild(anchor)
              setTimeout(() => URL.revokeObjectURL(url), 2000)
              setBusy('')
              say('已导出整库')
            })
            .catch((error) => {
              setBusy('')
              say(explain(error), true)
            })
        }

        const doImport = (event) => {
          const input = event.target
          const file = input && input.files ? input.files[0] : null
          if (input) input.value = ''
          if (!file) return
          if (busy !== '') return
          setBusy('import')
          const reader = new FileReader()
          reader.onload = () => {
            let parsed = null
            try {
              parsed = JSON.parse(String(reader.result || ''))
            } catch (error) {
              setBusy('')
              say('文件不是合法 JSON', true)
              return
            }
            api.memoryImport(parsed).then(
              () => {
                setBusy('')
                say('已导入整库，刷新后生效')
              },
              (error) => {
                setBusy('')
                say(explain(error), true)
              },
            )
          }
          reader.onerror = () => {
            setBusy('')
            say('文件读不出来', true)
          }
          reader.readAsText(file, 'utf-8')
        }

        return h(
          Card,
          { title: '导出与导入', note: '导出给一份整库 JSON，导入拿一份同样的文件把库换回来。导入前先导一份备份。' },
          h(
            'div',
            { className: 'gz-actions' },
            h(Button, { tone: 'primary', onClick: doExport, disabled: busy !== '' }, busy === 'export' ? '导出中' : '导出整库'),
            h(
              'label',
              { className: 'gz-file' },
              busy === 'import' ? '导入中' : '选择文件导入',
              h('input', { type: 'file', accept: '.json,application/json', style: { display: 'none' }, onChange: doImport, ref: fileRef }),
            ),
          ),
          message === '' ? null : h(Banner, { tone: failed ? 'error' : 'ok' }, message),
        )
      }

      function Memory({ onNotice }) {
        const [sub, setSub] = useState('affection')
        const notify = (message) => {
          if (typeof onNotice === 'function') onNotice(message)
        }

        const subs = [
          ['affection', '好感'],
          ['cards', '记忆'],
          ['timeline', '时间轴'],
          ['archive', '归档'],
          ['windows', '事件窗'],
          ['conflicts', '矛盾'],
          ['logs', '日志'],
          ['settings', '设置'],
        ]

        return h(
          Pane,
          {
            title: '记忆',
            subtitle: '记忆与好感',
            tone: 'memory',
            note: '好感、记忆卡、时间轴、归档、事件窗、矛盾、日志、设置。好感只给查看，不提供手改入口。',
          },
          h(
            'nav',
            { className: 'gz-subnav', role: 'tablist' },
            subs.map((entry) =>
              h(
                'button',
                {
                  key: entry[0],
                  type: 'button',
                  role: 'tab',
                  'aria-selected': sub === entry[0],
                  className: sub === entry[0] ? 'gz-subnav-item is-on' : 'gz-subnav-item',
                  onClick: () => setSub(entry[0]),
                },
                entry[1],
              ),
            ),
          ),
          sub === 'affection' ? h(AffectionSelf) : null,
          sub === 'cards' ? h(CardsBlock, { onNotice: notify }) : null,
          sub === 'timeline' ? h(TimelineBlock) : null,
          sub === 'archive' ? h(ArchiveBlock, { onNotice: notify }) : null,
          sub === 'windows' ? h(WindowsBlock) : null,
          sub === 'conflicts' ? h(ConflictsBlock) : null,
          sub === 'logs' ? h(LogsBlock) : null,
          sub === 'settings' ? h(SettingsBlock) : null,
          h(TransferBlock, { onNotice: notify }),
          h(EndpointTable, { group: 'memory' }),
        )
      }

      /** 好感自带取数，交给 AffectionBlock 渲染，方便单独挂。 */
      function AffectionSelf() {
        const state = useAsync(() => api.affection(), 'affection')
        return h(AffectionBlock, { state })
      }

      // ── 节气 ────────────────────────────────────────────────

      /** 词池形状容错，数组、{ moods }、{ items } 三种都接。 */
      function moodsOf(data) {
        if (Array.isArray(data)) return data
        if (data !== null && typeof data === 'object') {
          if (Array.isArray(data.moods)) return data.moods
          if (Array.isArray(data.items)) return data.items
          if (Array.isArray(data.pool)) return data.pool
        }
        return []
      }

      /** 七日预览形状容错，同上。 */
      function daysOf(data) {
        if (Array.isArray(data)) return data
        if (data !== null && typeof data === 'object') {
          if (Array.isArray(data.days)) return data.days
          if (Array.isArray(data.items)) return data.items
        }
        return []
      }

      /** 本地自然日的 YYYY-MM-DD。日界由后端按凌晨四点算，这里只填日期。 */
      function dateKeyOf(date) {
        const day = date instanceof Date ? date : new Date()
        return day.getFullYear() + '-' + pad(day.getMonth() + 1) + '-' + pad(day.getDate())
      }

      function numberText(value) {
        const number = Number(value)
        return Number.isFinite(number) ? String(Math.round(number * 100) / 100) : '—'
      }

      /** 词在平面上的四个象限，给词池筛选用。 */
      const QUADRANTS = [
        ['all', '全部'],
        ['warm', '好受 · 闹'],
        ['calm', '好受 · 静'],
        ['cold', '难挨 · 闹'],
        ['low', '难挨 · 静'],
      ]

      function quadrantOf(mood) {
        const v = Number(mood && mood.v)
        const a = Number(mood && mood.a)
        if (!Number.isFinite(v) || !Number.isFinite(a)) return ''
        if (v >= 0) return a >= 0.5 ? 'warm' : 'calm'
        return a >= 0.5 ? 'cold' : 'low'
      }

      function Mood() {
        const today = useAsync(() => api.moodToday(), 'mood-today')
        const pool = useAsync(() => api.moodPool(), 'mood-pool')
        const forecast = useAsync(() => api.moodForecast(7), 'mood-forecast')

        const [busy, setBusy] = useState('')
        const [error, setError] = useState('')
        const [query, setQuery] = useState('')
        const [quadrant, setQuadrant] = useState('all')
        const [pinKey, setPinKey] = useState('')
        const [pinDate, setPinDate] = useState(dateKeyOf())
        const [dayKey, setDayKey] = useState('')
        const [confirmReset, setConfirmReset] = useState(false)

        const value = today.data || {}
        const first = value.first
        const second = value.second
        const ratio = Number(value.ratio)
        const share = Number.isFinite(ratio) ? Math.round(ratio * 100) : null
        const moods = moodsOf(pool.data)
        const forecastDays = daysOf(forecast.data)
        const pinned = typeof value.pin === 'string' ? value.pin : ''
        const overrides =
          value.days !== null && typeof value.days === 'object' && !Array.isArray(value.days) ? value.days : {}
        const overrideDates = Object.keys(overrides).sort()

        /** 提交后把今日与预览一起刷新，词池不动。 */
        const run = (key, task, after) => {
          if (busy !== '') return
          setBusy(key)
          setError('')
          task().then(
            (data) => {
              setBusy('')
              if (typeof after === 'function') after(data)
              today.reload()
              forecast.reload()
            },
            (failure) => {
              setBusy('')
              setError(explain(failure))
            },
          )
        }

        const nameOfKey = (key) => {
          const hit = moods.find((item) => item.key === key || item.name === key)
          return hit ? text(hit.name, hit.key) : text(key, '')
        }

        const filtered = moods.filter((item) => {
          if (quadrant !== 'all' && quadrantOf(item) !== quadrant) return false
          if (query === '') return true
          const name = text(item.name, '')
          const key = text(item.key, '')
          return name.indexOf(query) >= 0 || key.toLowerCase().indexOf(query.toLowerCase()) >= 0
        })

        const pickOptions = moods.map((item) => h('option', { key: item.key, value: item.key }, text(item.name, item.key)))

        const todayTag = (item) => {
          if (first !== null && first !== undefined && first.key === item.key) return '今日主调'
          if (second !== null && second !== undefined && second.key === item.key) return '今日副调'
          return ''
        }

        const sourceHint = MOOD_SOURCE_HINT[value.source] || '每天按词池推一轮'

        return h(
          Pane,
          {
            title: '心情',
            subtitle: '每日心情',
            tone: 'mood',
            note: '四十六个词池，两根坐标。日界按凌晨四点，同一天结果确定。',
            action: h(
              Button,
              {
                onClick: () => {
                  today.reload()
                  pool.reload()
                  forecast.reload()
                },
                disabled: today.loading || pool.loading || forecast.loading,
              },
              today.loading || pool.loading || forecast.loading ? '刷新中' : '刷新',
            ),
          },
          today.error ? h(Failure, { error: today.error, onRetry: today.reload }) : null,
          error ? h(Banner, { tone: 'error' }, error) : null,
          h(
            Card,
            { title: '今日心情', note: value.date ? '日期 ' + value.date : null },
            today.loading && today.data === null
              ? h(Loading, null)
              : h(
                  'div',
                  { className: 'gz-mood' },
                  h(
                    'div',
                    { className: 'gz-mood-main' },
                    h('strong', { className: 'gz-mood-name' }, moodName(first) || '未算'),
                    second ? h('span', { className: 'gz-mood-second' }, '掺着 ' + moodName(second)) : null,
                    h(Badge, { tone: value.source === 'auto' ? null : 'warn' }, sourceText(value.source)),
                  ),
                  share === null
                    ? null
                    : h('div', { className: 'gz-bar' }, h('span', { className: 'gz-bar-fill', style: { width: share + '%' } })),
                  share === null ? null : h('p', { className: 'gz-muted' }, '主调占 ' + share + '%，副调占 ' + (100 - share) + '%。'),
                  first && first.line ? h('p', { className: 'gz-quote' }, first.line) : null,
                  h('p', { className: 'gz-muted' }, sourceHint),
                  pinned !== '' ? h('p', { className: 'gz-muted' }, '当前固定的是「' + nameOfKey(pinned) + '」，取消固定后回到每日一轮。') : null,
                ),
          ),
          h(
            Card,
            {
              title: '词池',
              note: moods.length === 0 ? '等词池接口' : '共 ' + moods.length + ' 个词，点「固定」就把它钉到今天之后',
            },
            pool.error ? h(Failure, { error: pool.error, onRetry: pool.reload }) : null,
            h(
              'div',
              { className: 'gz-toolbar' },
              h('input', {
                className: 'gz-search',
                type: 'search',
                value: query,
                placeholder: '搜词名或 key',
                'aria-label': '搜词池',
                onChange: (event) => setQuery(event.target.value),
              }),
              h(
                'select',
                { className: 'gz-select', value: quadrant, 'aria-label': '按象限筛', onChange: (event) => setQuadrant(event.target.value) },
                QUADRANTS.map((row) => h('option', { key: row[0], value: row[0] }, row[1])),
              ),
              h('span', { className: 'gz-muted' }, filtered.length + ' 个'),
            ),
            filtered.length === 0
              ? h(Empty, {
                  title: moods.length === 0 ? '词池还没接上' : '没有匹配的词',
                  note: moods.length === 0 ? '后端把 /mood/pool 接好就有内容。' : '换个词或换一个象限。',
                })
              : h(
                  'ul',
                  { className: 'gz-mood-pool' },
                  filtered.map((item) =>
                    h(
                      'li',
                      { key: item.key, className: 'gz-mood-cell' },
                      h(
                        'div',
                        { className: 'gz-mood-cell-head' },
                        h('strong', { className: 'gz-mood-cell-name' }, text(item.name, item.key)),
                        todayTag(item) !== '' ? h(Badge, { tone: 'accent' }, todayTag(item)) : null,
                        pinned === item.key ? h(Badge, { tone: 'warn' }, '固定中') : null,
                        h('span', { className: 'gz-mood-cell-meta' }, 'v ' + numberText(item.v) + ' · a ' + numberText(item.a)),
                      ),
                      item.line ? h('p', { className: 'gz-mood-cell-line' }, item.line) : null,
                      h(
                        'button',
                        {
                          type: 'button',
                          className: 'gz-mood-pin',
                          disabled: busy !== '',
                          onClick: () =>
                            run('pin:' + item.key, () => api.moodPin({ pin: pinned === item.key ? null : item.key })),
                        },
                        pinned === item.key ? '取消固定' : '固定',
                      ),
                    ),
                  ),
                ),
          ),
          h(
            Card,
            { title: '七日预览', note: '只读推演，不动内存链，不写已用记录。' },
            forecast.error ? h(Failure, { error: forecast.error, onRetry: forecast.reload }) : null,
            forecast.loading && forecast.data === null
              ? h(Loading, null)
              : forecastDays.length === 0
                ? h(Empty, { title: '预览还没接上', note: '后端把 /mood/forecast 接好就有内容。' })
                : h(
                    'ul',
                    { className: 'gz-days' },
                    forecastDays.map((day, index) => {
                      const dayFirst = moodName(day.first) || nameOfKey(day.key)
                      const daySecond = moodName(day.second)
                      const dayRatio = Number(day.ratio)
                      const dayPct = Number.isFinite(dayRatio) ? Math.round(dayRatio * 100) : null
                      return h(
                        'li',
                        { key: day.date ? day.date + ':' + index : String(index), className: 'gz-day-row' },
                        h('span', { className: 'gz-day-date' }, text(day.date, '—')),
                        h(
                          'span',
                          { className: 'gz-day-name' },
                          dayFirst || '未算',
                          daySecond ? h('span', { className: 'gz-muted' }, ' 掺 ' + daySecond) : null,
                        ),
                        dayPct === null
                          ? h('span', { className: 'gz-bar' })
                          : h('span', { className: 'gz-bar' }, h('span', { className: 'gz-bar-fill', style: { width: dayPct + '%' } })),
                        h('span', { className: 'gz-day-source' }, sourceText(day.source)),
                      )
                    }),
                  ),
          ),
          h(
            Card,
            { title: '手动指定', note: '固定一个词会一直盖过每日推演。按日指定只改那一天，第二天恢复每日推演。' },
            pinned !== ''
              ? h('p', { className: 'gz-muted' }, '当前固定：' + nameOfKey(pinned) + '。固定优先于按日指定与每日推演。')
              : null,
            h(
              'div',
              { className: 'gz-form' },
              h(
                'div',
                { className: 'gz-field' },
                h('span', { className: 'gz-field-label' }, '固定一个词'),
                h(
                  'div',
                  { className: 'gz-actions' },
                  h(
                    'select',
                    { className: 'gz-select', value: pinKey, 'aria-label': '选一个词固定', onChange: (event) => setPinKey(event.target.value) },
                    h('option', { value: '' }, '选一个词'),
                    pickOptions,
                  ),
                  h(
                    Button,
                    {
                      tone: 'primary',
                      disabled: busy !== '',
                      onClick: () => {
                        if (pinKey === '') {
                          setError('先选一个词再固定')
                          return
                        }
                        run('pin', () => api.moodPin({ pin: pinKey }))
                      },
                    },
                    busy === 'pin' ? '保存中' : '固定',
                  ),
                  h(
                    Button,
                    { disabled: busy !== '', onClick: () => run('unpin', () => api.moodPin({ pin: null })) },
                    busy === 'unpin' ? '取消中' : '取消固定',
                  ),
                ),
              ),
              h(
                'div',
                { className: 'gz-field' },
                h('span', { className: 'gz-field-label' }, '按日期指定'),
                h(
                  'div',
                  { className: 'gz-actions' },
                  h('input', {
                    className: 'gz-input',
                    type: 'date',
                    value: pinDate,
                    'aria-label': '哪一天',
                    onChange: (event) => setPinDate(event.target.value),
                  }),
                  h(
                    'select',
                    { className: 'gz-select', value: dayKey, 'aria-label': '那天用哪个词', onChange: (event) => setDayKey(event.target.value) },
                    h('option', { value: '' }, '选一个词'),
                    pickOptions,
                  ),
                  h(
                    Button,
                    {
                      tone: 'primary',
                      disabled: busy !== '',
                      onClick: () => {
                        if (pinDate === '' || dayKey === '') {
                          setError('日期与词都要选')
                          return
                        }
                        run('day', () => api.moodDays({ date: pinDate, key: dayKey }), () => {
                          setDayKey('')
                        })
                      },
                    },
                    busy === 'day' ? '保存中' : '指定',
                  ),
                ),
              ),
            ),
            h('p', { className: 'gz-field-label' }, '已经指定的日子'),
            overrideDates.length === 0
              ? h('p', { className: 'gz-muted' }, '还没有按日指定。')
              : h(
                  'ul',
                  { className: 'gz-rows' },
                  overrideDates.map((date) =>
                    h(
                      'li',
                      { key: date, className: 'gz-row' },
                      h('span', { className: 'gz-row-name' }, date),
                      h('span', null, nameOfKey(overrides[date])),
                      h(
                        'span',
                        { className: 'gz-row-side' },
                        h(
                          Button,
                          {
                            disabled: busy !== '',
                            onClick: () => run('day-del:' + date, () => api.moodDays({ date, key: null })),
                          },
                          '删除',
                        ),
                      ),
                    ),
                  ),
                ),
            confirmReset
              ? h(
                  'div',
                  { className: 'gz-actions' },
                  h('span', { className: 'gz-muted' }, '清掉固定与所有按日指定？'),
                  h(
                    Button,
                    { tone: 'danger', disabled: busy !== '', onClick: () => run('reset', () => api.moodReset(), () => setConfirmReset(false)) },
                    busy === 'reset' ? '清空中' : '确认清空',
                  ),
                  h(Button, { onClick: () => setConfirmReset(false) }, '取消'),
                )
              : h(
                  Button,
                  { onClick: () => setConfirmReset(true), disabled: busy !== '' },
                  '清空全部覆盖',
                ),
          ),
          h(EndpointTable, { group: 'mood' }),
        )
      }

      // ── 日记 ────────────────────────────────────────────────
      //
      // 日记正文对用户不展示，只有规则她能改。
      // 后端那五条正文接口保留着，界面不调用。

      function ruleTextOf(data) {
        if (typeof data === 'string') return data
        if (data !== null && typeof data === 'object') {
          if (typeof data.text === 'string') return data.text
          if (typeof data.rule === 'string') return data.rule
        }
        return ''
      }

      function Diary() {
        const rule = useAsync(() => api.diaryRule(), 'diary-rule')
        const [busy, setBusy] = useState('')
        const [error, setError] = useState('')
        const [draft, setDraft] = useState(null)
        const [confirm, setConfirm] = useState(false)

        const ruleValue = draft !== null ? draft : ruleTextOf(rule.data)

        const save = () => {
          if (busy !== '') return
          setBusy('rule')
          setError('')
          api.diarySaveRule({ text: ruleValue }).then(
            () => {
              setBusy('')
              setConfirm(false)
              setDraft(null)
              rule.reload()
            },
            (failure) => {
              setBusy('')
              setError(explain(failure))
            },
          )
        }

        return h(
          Pane,
          {
            title: '日记',
            tone: 'diary',
            note: '这里只管日记规则。规则决定记什么、怎么写、什么不写。',
            action: h(Button, { onClick: rule.reload, disabled: rule.loading }, rule.loading ? '读取中' : '刷新'),
          },
          rule.error ? h(Failure, { error: rule.error, onRetry: rule.reload }) : null,
          error ? h(Banner, { tone: 'error' }, error) : null,
          h(
            Card,
            { title: '日记规则', note: '改的是 .dsh\\diary\\日记规则.md，保存前后端留一份备份。' },
            rule.loading && rule.data === null
              ? h(Loading, null)
              : h(
                  'div',
                  { className: 'gz-form' },
                  h('textarea', {
                    className: 'gz-textarea gz-textarea-tall',
                    value: ruleValue,
                    rows: 14,
                    placeholder: '规则文件还不存在时，保存会新建一份',
                    onChange: (event) => setDraft(event.target.value),
                  }),
                  h(
                    'div',
                    { className: 'gz-actions' },
                    h('span', { className: 'gz-muted' }, count(ruleValue.length) + ' 字'),
                    confirm
                      ? [
                          h('span', { key: 'ask', className: 'gz-muted' }, '覆盖规则文件？'),
                          h(Button, { key: 'yes', tone: 'danger', disabled: busy !== '', onClick: save }, busy === 'rule' ? '保存中' : '确认保存'),
                          h(Button, { key: 'no', onClick: () => setConfirm(false) }, '取消'),
                        ]
                      : h(Button, { key: 'save', tone: 'primary', onClick: () => setConfirm(true) }, '保存规则'),
                    h(Button, { key: 'reset', onClick: () => setDraft(null), disabled: busy !== '' }, '恢复原值'),
                  ),
                ),
          ),
          h(EndpointTable, { group: 'diary' }),
        )
      }

      // ── 面板 ────────────────────────────────────────────────

      function Panel() {
        const [tab, setTab] = useState('overview')
        const [notice, setNotice] = useState('')
        const overview = useAsync(() => api.overview(), 'overview')

        useEffect(() => {
          if (!notice) return undefined
          const timer = setTimeout(() => setNotice(''), 4200)
          return () => clearTimeout(timer)
        }, [notice])

        const notify = useCallback((message) => setNotice(String(message || '')), [])
        const value = overview.data || {}
        const headLine = [
          value.persona && value.persona.name ? '人设 ' + value.persona.name : '人设未接',
          value.affection && value.affection.value !== undefined ? '好感 ' + value.affection.value : '好感未接',
          value.mood && value.mood.first ? '心情 ' + moodName(value.mood.first) : '心情未接',
        ].join(' · ')

        return h(
          'div',
          { className: 'gz' },
          h(
            'header',
            { className: 'gz-head' },
            h(
              'div',
              null,
              h('h2', { className: 'gz-title' }, '归藏'),
              h('p', { className: 'gz-sub' }, '角色卡、记忆、心情、日记，四份数据一处管。'),
            ),
            h(
              'div',
              { className: 'gz-head-side' },
              h('span', { className: 'gz-muted' }, headLine),
              h(Button, { onClick: overview.reload, disabled: overview.loading }, overview.loading ? '刷新中' : '刷新'),
            ),
          ),
          h(
            'div',
            { className: 'gz-layout' },
            h(
              'nav',
              { className: 'gz-nav', role: 'tablist', 'aria-label': '归藏分区' },
              NAV.map((entry) =>
                h(
                  'button',
                  {
                    key: entry[0],
                    type: 'button',
                    role: 'tab',
                    'aria-selected': tab === entry[0],
                    className:
                      'gz-nav-item gz-tone-' + entry[0] + (tab === entry[0] ? ' is-on' : ''),
                    onClick: () => setTab(entry[0]),
                  },
                  entry[1],
                ),
              ),
            ),
            h(
              'main',
              { className: 'gz-main' },
              tab === 'overview' && h(Overview, { overview, onRefresh: overview.reload, onNavigate: (key) => setTab(key) }),
              tab === 'persona' && h(Persona, { onNotice: notify }),
              tab === 'memory' && h(Memory, { onNotice: notify }),
              tab === 'mood' && h(Mood, null),
              tab === 'diary' && h(Diary, null),
            ),
          ),
          notice
            ? h(
                'div',
                { className: 'gz-toast', role: 'status' },
                h('span', null, notice),
                h('button', { type: 'button', className: 'gz-toast-x', onClick: () => setNotice(''), 'aria-label': '关闭提示' }, '×'),
              )
            : null,
        )
      }

      // ── 样式 ────────────────────────────────────────────────

      const CSS = `
/* 宿主设置面板是 role=dialog 的容器，里面装着 .gz 时把它拉宽到一千二。 */
[role=dialog]:has(.gz){width:min(1200px,calc(100vw - 40px))!important;max-width:1200px!important}

.gz {
  --gz-accent: var(--dsw-alias-state-business-primary);
  --gz-accent-soft: color-mix(in srgb, var(--gz-accent) 14%, transparent);
  --gz-accent-line: color-mix(in srgb, var(--gz-accent) 42%, var(--dsw-alias-border-l1));
  --gz-pink: color-mix(in srgb, var(--dsw-alias-state-error-primary) 62%, var(--dsw-alias-state-business-primary));
  --gz-pink-deep: color-mix(in srgb, var(--gz-pink) 58%, var(--dsw-alias-label-secondary));
  color: var(--dsw-alias-label-primary);
  font: 14px/1.7 system-ui, -apple-system, "Segoe UI", "Microsoft YaHei", sans-serif;
  min-width: 0;
  max-width: 1120px;
  padding: 10px 4px 40px;
}

.gz-tone-overview { --gz-accent: color-mix(in srgb, var(--dsw-alias-state-business-primary) 55%, var(--dsw-alias-state-success-primary)); }
.gz-tone-persona { --gz-accent: var(--dsw-alias-state-business-primary); }
.gz-tone-memory { --gz-accent: var(--dsw-alias-state-warning-primary); }
.gz-tone-mood { --gz-accent: var(--dsw-alias-state-success-primary); }
.gz-tone-diary { --gz-accent: color-mix(in srgb, var(--dsw-alias-state-error-primary) 60%, var(--dsw-alias-label-secondary)); }
.gz *, .gz *::before, .gz *::after { box-sizing: border-box; }
.gz h2, .gz h3, .gz h4, .gz p { margin: 0; }
.gz ul { margin: 0; padding: 0; list-style: none; }
.gz button, .gz input, .gz select, .gz textarea { font: inherit; color: inherit; }

.gz-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 20px; flex-wrap: wrap; margin-bottom: 26px; padding-bottom: 16px; border-bottom: 1px solid var(--dsw-alias-border-l1); }
.gz-title { font-size: 24px; letter-spacing: .04em; }
.gz-sub { color: var(--dsw-alias-label-tertiary); font-size: 13px; margin-top: 5px; }
.gz-head-side { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
.gz-muted { color: var(--dsw-alias-label-tertiary); font-size: 12px; }

.gz-layout { display: grid; grid-template-columns: 176px minmax(0, 1fr); gap: 30px; align-items: start; }
.gz-nav { display: flex; flex-direction: column; gap: 4px; position: sticky; top: 12px; }
.gz-nav-item { text-align: left; border: 0; background: transparent; border-left: 3px solid transparent; border-radius: 0 9px 9px 0; padding: 10px 14px; cursor: pointer; color: var(--dsw-alias-label-secondary); }
.gz-nav-item:hover { background: var(--dsw-alias-interactive-bg-hover); color: var(--dsw-alias-label-primary); }
.gz-nav-item.is-on { border-left-color: var(--gz-accent); background: var(--gz-accent-soft); color: var(--dsw-alias-label-primary); font-weight: 600; }
.gz-nav-item:focus-visible { outline: 2px solid var(--gz-accent); outline-offset: 1px; }
.gz-main { min-width: 0; display: flex; flex-direction: column; gap: 22px; }

.gz-pane { display: flex; flex-direction: column; gap: 22px; min-width: 0; }
.gz-pane-head { display: flex; align-items: flex-end; justify-content: space-between; gap: 18px; flex-wrap: wrap; padding-bottom: 12px; border-bottom: 2px solid var(--gz-accent-line); }
.gz-pane-heading { display: flex; align-items: center; gap: 10px; }
.gz-pane-mark { display: block; width: 6px; height: 22px; border-radius: 999px; background: var(--gz-accent); flex: 0 0 auto; }
.gz-pane-headside { display: flex; align-items: center; gap: 14px; flex-wrap: wrap; padding-bottom: 2px; }
.gz-pane-title { font-size: 19px; font-weight: 600; letter-spacing: .02em; }
.gz-pane-titles { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
.gz-pane-subtitle { color: var(--dsw-alias-label-tertiary); font-size: 12px; letter-spacing: .04em; }
.gz-pane-note { color: var(--dsw-alias-label-tertiary); font-size: 12px; max-width: 58ch; }

.gz-card { border: 1px solid var(--dsw-alias-border-l1); border-left: 3px solid var(--gz-accent-line); border-radius: 12px; padding: 18px 20px 20px; background: var(--dsw-alias-bg-layer-1); min-width: 0; display: flex; flex-direction: column; gap: 14px; }
.gz-card-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 12px; flex-wrap: wrap; margin-bottom: 4px; }
.gz-card-title { font-size: 15px; font-weight: 600; }
.gz-card-note { color: var(--dsw-alias-label-tertiary); font-size: 12px; margin-top: 4px; line-height: 1.6; }

.gz-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(240px, 1fr)); gap: 18px; }
.gz-grid-tight { grid-template-columns: repeat(auto-fit, minmax(180px, 1fr)); gap: 10px 20px; }
.gz-stats { display: grid; grid-template-columns: repeat(auto-fit, minmax(148px, 1fr)); gap: 14px; }
.gz-stats-tight { grid-template-columns: repeat(auto-fit, minmax(118px, 1fr)); }
.gz-stat { border: 1px solid var(--dsw-alias-border-l1); border-radius: 12px; padding: 16px 18px; background: var(--dsw-alias-bg-layer-1); display: flex; flex-direction: column; gap: 6px; min-width: 0; }
.gz-stat.is-link { text-align: left; cursor: pointer; font: inherit; color: inherit; }
.gz-stat.is-link:hover { background: var(--gz-accent-soft); }
.gz-stat.is-link:focus-visible { outline: 2px solid var(--gz-accent); outline-offset: 1px; }
.gz-stat-label { color: var(--dsw-alias-label-tertiary); font-size: 12px; letter-spacing: .02em; }
.gz-stat-line { display: flex; align-items: baseline; gap: 4px; min-width: 0; }
.gz-stat-value { font-size: 26px; line-height: 1.2; font-variant-numeric: tabular-nums; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.gz-stat-unit { color: var(--dsw-alias-label-tertiary); font-size: 12px; }
.gz-stat-note { color: var(--dsw-alias-label-secondary); font-size: 12px; overflow-wrap: anywhere; }

.gz-kv { display: flex; justify-content: space-between; align-items: baseline; gap: 14px; font-size: 13px; padding: 8px 0; border-bottom: 1px dashed var(--dsw-alias-border-l1); }
.gz-kv:last-child { border-bottom: 0; }
.gz-kv-key { color: var(--dsw-alias-label-tertiary); flex: 0 0 auto; }
.gz-kv-val { min-width: 0; text-align: right; overflow-wrap: anywhere; }

.gz-badge { display: inline-block; font-size: 11px; line-height: 18px; padding: 0 7px; border-radius: 999px; border: 1px solid var(--dsw-alias-border-l1); color: var(--dsw-alias-label-tertiary); white-space: nowrap; }
.gz-badge-accent { border-color: var(--dsw-alias-state-business-primary); color: var(--dsw-alias-state-business-primary); }
.gz-badge-ok { border-color: var(--dsw-alias-state-success-primary); color: var(--dsw-alias-state-success-primary); }
.gz-badge-warn { border-color: var(--dsw-alias-state-warning-primary); color: var(--dsw-alias-state-warning-primary); }
.gz-badge-error { border-color: var(--dsw-alias-state-error-primary); color: var(--dsw-alias-state-error-primary); }

.gz-banner { border: 1px solid var(--dsw-alias-border-l1); border-radius: 10px; padding: 9px 12px; font-size: 13px; background: var(--dsw-alias-bg-layer-2); }
.gz-banner-warn { border-color: var(--dsw-alias-state-warning-primary); color: var(--dsw-alias-state-warning-primary); }
.gz-banner-error { border-color: var(--dsw-alias-state-error-primary); color: var(--dsw-alias-state-error-primary); }
.gz-failure { display: flex; flex-direction: column; gap: 8px; align-items: flex-start; }
.gz-failure-foot { display: flex; gap: 8px; }

.gz-empty { border: 1px dashed var(--dsw-alias-border-l1); border-radius: 10px; padding: 20px; text-align: center; }
.gz-empty-title { font-size: 13px; color: var(--dsw-alias-label-secondary); }
.gz-empty-note { font-size: 12px; color: var(--dsw-alias-label-tertiary); margin-top: 4px; }
.gz-loading { color: var(--dsw-alias-label-tertiary); font-size: 12px; padding: 8px 0; }

.gz-btn { font: inherit; font-size: 12px; padding: 6px 13px; border-radius: 9px; border: 1px solid var(--dsw-alias-border-l1); background: transparent; cursor: pointer; }
.gz-btn:hover { background: var(--dsw-alias-interactive-bg-hover); }
.gz-btn:focus-visible { outline: 2px solid var(--dsw-alias-state-business-primary); outline-offset: 1px; }
.gz-btn:disabled { opacity: .45; cursor: default; }
.gz-btn-primary { border-color: var(--gz-accent); color: var(--gz-accent); }
.gz-btn-danger { border-color: var(--dsw-alias-state-error-primary); color: var(--dsw-alias-state-error-primary); }

.gz-rows { display: flex; flex-direction: column; gap: 10px; }
.gz-row { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; padding: 11px 13px; border: 1px solid var(--dsw-alias-border-l1); border-radius: 10px; font-size: 13px; }
.gz-row-name { font-weight: 600; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.gz-row-side { margin-left: auto; color: var(--dsw-alias-label-secondary); font-variant-numeric: tabular-nums; }

.gz-scopes { display: flex; gap: 6px; flex-wrap: wrap; margin-bottom: 8px; }
.gz-scope { font: inherit; font-size: 12px; padding: 3px 11px; border-radius: 999px; border: 1px solid var(--dsw-alias-border-l1); color: var(--dsw-alias-label-tertiary); background: transparent; cursor: pointer; }
.gz-scope:hover { background: var(--dsw-alias-interactive-bg-hover); }
.gz-scope:focus-visible { outline: 2px solid var(--dsw-alias-state-business-primary); outline-offset: 1px; }
.gz-scope:disabled { opacity: .5; cursor: default; }
.gz-scope.is-on { border-color: var(--dsw-alias-state-business-primary); color: var(--dsw-alias-state-business-primary); }

.gz-form { display: flex; flex-direction: column; gap: 10px; }
.gz-field { display: flex; flex-direction: column; gap: 4px; }
.gz-field-label { font-size: 12px; color: var(--dsw-alias-label-tertiary); }
.gz-input, .gz-textarea, .gz-select { font: inherit; font-size: 13px; color: inherit; background: transparent; border: 1px solid var(--dsw-alias-border-l1); border-radius: 8px; padding: 7px 10px; outline: none; min-width: 0; }
.gz-input:focus, .gz-textarea:focus, .gz-select:focus { border-color: var(--dsw-alias-state-business-primary); }
.gz-input:disabled, .gz-textarea:disabled, .gz-select:disabled { opacity: .6; }
.gz-input { max-width: 420px; }
.gz-input-inline { flex: 1 1 200px; max-width: 320px; padding: 4px 8px; }
.gz-textarea { width: 100%; resize: vertical; line-height: 1.6; }
.gz-textarea-tall { min-height: 190px; }
.gz-select { max-width: 260px; flex: 0 1 220px; }
.gz-actions { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.gz-file { font-size: 12px; padding: 5px 11px; border-radius: 8px; border: 1px dashed var(--dsw-alias-border-l1); color: var(--dsw-alias-label-tertiary); cursor: pointer; }
.gz-file:hover { background: var(--dsw-alias-interactive-bg-hover); }

.gz-persona-row { display: flex; flex-direction: column; gap: 10px; padding: 14px 16px; border: 1px solid var(--dsw-alias-border-l1); border-radius: 10px; background: var(--dsw-alias-bg-layer-1); }
.gz-persona-line { display: grid; grid-template-columns: minmax(120px, 1fr) auto auto; gap: 16px; align-items: center; }
.gz-persona-name { font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.gz-persona-badges { display: inline-flex; gap: 6px; flex-wrap: wrap; }
.gz-persona-meta { display: flex; gap: 12px; justify-content: flex-end; min-width: 140px; color: var(--dsw-alias-label-tertiary); font-size: 12px; white-space: nowrap; }
.gz-persona-actions { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
.gz-persona-actions .gz-btn { font-size: 11px; padding: 4px 10px; border-radius: 8px; }
.gz-full { width: 100%; }
.gz-pre { margin: 0; padding: 10px 12px; max-height: 280px; overflow: auto; white-space: pre-wrap; overflow-wrap: anywhere; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 12px; line-height: 1.6; border: 1px solid var(--dsw-alias-border-l1); border-radius: 8px; background: var(--dsw-alias-bg-layer-2); }

.gz-ws-list { display: flex; flex-direction: column; }
.gz-ws-row { display: flex; align-items: center; justify-content: space-between; gap: 10px; flex-wrap: wrap; padding: 7px 0; border-bottom: 1px dashed var(--dsw-alias-border-l1); }
.gz-ws-row:last-child { border-bottom: 0; }
.gz-path { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 12px; color: var(--dsw-alias-label-secondary); overflow-wrap: anywhere; min-width: 0; }
.gz-kv-row { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; padding: 4px 0; font-size: 13px; }

.gz-subnav { display: flex; gap: 2px; flex-wrap: wrap; border-bottom: 1px solid var(--dsw-alias-border-l1); }
.gz-subnav-item { border: 0; background: transparent; padding: 7px 12px; cursor: pointer; color: var(--dsw-alias-label-tertiary); border-bottom: 2px solid transparent; margin-bottom: -1px; border-radius: 6px 6px 0 0; }
.gz-subnav-item:hover { background: var(--dsw-alias-interactive-bg-hover); color: var(--dsw-alias-label-primary); }
.gz-subnav-item.is-on { color: var(--dsw-alias-label-primary); border-bottom-color: var(--gz-accent); font-weight: 600; }
.gz-subnav-item:focus-visible { outline: 2px solid var(--gz-accent); outline-offset: 1px; }

.gz-bar { height: 8px; border-radius: 999px; background: var(--dsw-alias-bg-layer-2); overflow: hidden; margin: 8px 0 6px; }
.gz-bar-fill { display: block; height: 100%; border-radius: 999px; background: var(--gz-accent); }
.gz-bar-row { display: grid; grid-template-columns: 58px minmax(0, 1fr) 46px; align-items: center; gap: 8px; margin: 5px 0; font-size: 12px; }
.gz-bar-row .gz-bar { margin: 0; height: 6px; }
.gz-bar-label { color: var(--dsw-alias-label-tertiary); }
.gz-bar-value { text-align: right; color: var(--dsw-alias-label-secondary); font-variant-numeric: tabular-nums; }
.gz-band { display: grid; grid-template-columns: repeat(9, minmax(86px, 1fr)); gap: 8px; overflow-x: auto; padding: 4px 2px 8px; }
.gz-band-seg { display: flex; flex-direction: column; gap: 6px; padding: 11px 10px 10px; border-radius: 11px; border: 1px solid var(--dsw-alias-border-l1); background: var(--dsw-alias-bg-layer-1); min-width: 0; }
.gz-band-seg.is-on { border-color: var(--gz-accent); background: var(--gz-accent-soft); }
.gz-band-seg.is-zero { border-left-width: 2px; border-left-style: solid; border-left-color: var(--dsw-alias-label-secondary); }
.gz-band-tone { display: block; height: 9px; border-radius: 999px; }
.gz-band-tone-1 { background: color-mix(in srgb, var(--dsw-alias-label-tertiary) 72%, var(--dsw-alias-bg-layer-2)); }
.gz-band-tone-2 { background: color-mix(in srgb, var(--dsw-alias-state-error-primary) 30%, var(--dsw-alias-bg-layer-2)); }
.gz-band-tone-3 { background: color-mix(in srgb, var(--dsw-alias-state-error-primary) 52%, var(--dsw-alias-bg-layer-2)); }
.gz-band-tone-4 { background: color-mix(in srgb, var(--dsw-alias-state-error-primary) 76%, var(--dsw-alias-bg-layer-2)); }
.gz-band-tone-5 { background: color-mix(in srgb, var(--dsw-alias-state-error-primary) 55%, var(--dsw-alias-state-warning-primary)); }
.gz-band-tone-6 { background: var(--dsw-alias-state-warning-primary); }
.gz-band-tone-7 { background: color-mix(in srgb, var(--dsw-alias-state-warning-primary) 55%, var(--dsw-alias-state-business-primary)); }
.gz-band-tone-8 { background: var(--dsw-alias-state-business-primary); }
.gz-band-tone-9 { background: var(--dsw-alias-state-success-primary); }
.gz-band-name { font-size: 12px; font-weight: 600; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.gz-band-legacy { font-size: 11px; color: var(--dsw-alias-label-tertiary); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.gz-band-range { font-size: 10px; color: var(--dsw-alias-label-tertiary); font-variant-numeric: tabular-nums; white-space: nowrap; }
.gz-band-now { font-size: 10px; color: var(--gz-accent); font-weight: 600; }

.gz-affection { display: flex; flex-direction: column; gap: 12px; }
.gz-affection-head { display: flex; align-items: baseline; gap: 14px; flex-wrap: wrap; }
.gz-affection-value { font-size: 36px; line-height: 1.05; font-variant-numeric: tabular-nums; }
.gz-affection-level { font-size: 15px; font-weight: 600; color: var(--gz-accent); }
.gz-affection-maslow { font-size: 12px; color: var(--dsw-alias-label-tertiary); }

.gz-mood { display: flex; flex-direction: column; gap: 6px; }
.gz-mood-main { display: flex; align-items: baseline; gap: 10px; flex-wrap: wrap; }
.gz-mood-name { font-size: 26px; line-height: 1.2; }
.gz-mood-second { color: var(--dsw-alias-label-secondary); font-size: 14px; }
.gz-quote { border-left: 2px solid var(--dsw-alias-border-l2); padding-left: 10px; color: var(--dsw-alias-label-secondary); font-size: 13px; }

.gz-toolbar { display: flex; gap: 8px; flex-wrap: wrap; align-items: center; margin-bottom: 10px; }
.gz-search { flex: 1 1 220px; min-width: 150px; font: inherit; font-size: 13px; color: inherit; background: transparent; border: 1px solid var(--dsw-alias-border-l1); border-radius: 8px; padding: 7px 10px; outline: none; }
.gz-search:focus { border-color: var(--dsw-alias-state-business-primary); }
.gz-mood-pool { display: grid; grid-template-columns: repeat(auto-fill, minmax(216px, 1fr)); gap: 8px; }
.gz-mood-cell { border: 1px solid var(--dsw-alias-border-l1); border-radius: 9px; padding: 9px 11px; display: flex; flex-direction: column; gap: 4px; min-width: 0; }
.gz-mood-cell-head { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
.gz-mood-cell-name { font-size: 13px; }
.gz-mood-cell-meta { margin-left: auto; font-size: 11px; color: var(--dsw-alias-label-tertiary); font-variant-numeric: tabular-nums; white-space: nowrap; }
.gz-mood-cell-line { font-size: 12px; color: var(--dsw-alias-label-secondary); overflow-wrap: anywhere; }
.gz-mood-pin { align-self: flex-start; font: inherit; font-size: 11px; padding: 1px 8px; border-radius: 999px; border: 1px solid var(--dsw-alias-border-l1); background: transparent; color: var(--dsw-alias-label-tertiary); cursor: pointer; }
.gz-mood-pin:hover { background: var(--dsw-alias-interactive-bg-hover); color: var(--dsw-alias-label-primary); }
.gz-mood-pin:focus-visible { outline: 2px solid var(--dsw-alias-state-business-primary); outline-offset: 1px; }
.gz-mood-pin:disabled { opacity: .5; cursor: default; }
.gz-days { display: flex; flex-direction: column; gap: 4px; }
.gz-day-row { display: grid; grid-template-columns: 92px minmax(0, 1fr) 120px 64px; align-items: center; gap: 10px; padding: 6px 0; border-bottom: 1px dashed var(--dsw-alias-border-l1); font-size: 13px; }
.gz-day-row:last-child { border-bottom: 0; }
.gz-day-date { font-size: 12px; color: var(--dsw-alias-label-tertiary); font-variant-numeric: tabular-nums; }
.gz-day-name { min-width: 0; overflow-wrap: anywhere; }
.gz-day-source { font-size: 11px; color: var(--dsw-alias-label-tertiary); text-align: right; }
.gz-day-row .gz-bar { margin: 0; height: 6px; }

.gz-split { display: grid; grid-template-columns: minmax(0, 260px) minmax(0, 1fr); gap: 12px; align-items: start; }
.gz-tree { display: flex; flex-direction: column; gap: 10px; font-size: 13px; }
.gz-tree-group { display: flex; flex-direction: column; gap: 4px; }
.gz-tree-months { display: flex; flex-direction: column; gap: 2px; padding-left: 12px; color: var(--dsw-alias-label-secondary); font-size: 12px; }
.gz-tree-months li { display: flex; }
.gz-tree-month { font: inherit; font-size: 12px; flex: 1 1 auto; display: flex; justify-content: space-between; gap: 8px; text-align: left; border: 0; background: transparent; padding: 3px 7px; border-radius: 6px; color: var(--dsw-alias-label-secondary); cursor: pointer; }
.gz-tree-month:hover { background: var(--dsw-alias-interactive-bg-hover); color: var(--dsw-alias-label-primary); }
.gz-tree-month:focus-visible { outline: 2px solid var(--dsw-alias-state-business-primary); outline-offset: 1px; }
.gz-tree-month.is-on { background: var(--dsw-alias-bg-layer-2); color: var(--dsw-alias-label-primary); font-weight: 600; }

.gz-entries { display: flex; flex-direction: column; gap: 6px; }
.gz-entry { border: 1px solid var(--dsw-alias-border-l1); border-radius: 8px; padding: 8px 10px; display: flex; flex-direction: column; gap: 5px; min-width: 0; }
.gz-entry.is-backfill { background: var(--dsw-alias-bg-layer-2); }
.gz-entry.is-raw { border-style: dashed; }
.gz-entry-head { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.gz-entry-time { font-size: 12px; color: var(--dsw-alias-label-tertiary); font-variant-numeric: tabular-nums; }
.gz-entry-session { font-size: 11px; padding: 0 7px; border-radius: 999px; border: 1px solid var(--dsw-alias-border-l1); color: var(--dsw-alias-label-secondary); white-space: nowrap; }
.gz-entry-actions { margin-left: auto; display: flex; gap: 6px; }
.gz-entry-text { font-size: 13px; overflow-wrap: anywhere; }
.gz-entry-raw { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 12px; color: var(--dsw-alias-label-secondary); overflow-wrap: anywhere; }
.gz-raw { border-top: 1px dashed var(--dsw-alias-border-l1); padding-top: 8px; margin-top: 8px; }
.gz-raw-summary { cursor: pointer; font-size: 12px; color: var(--dsw-alias-state-warning-primary); list-style: none; }
.gz-raw-summary::-webkit-details-marker { display: none; }
.gz-raw-summary::before { content: "▸ "; }
.gz-raw[open] .gz-raw-summary::before { content: "▾ "; }
.gz-check { display: inline-flex; align-items: center; gap: 5px; font-size: 12px; color: var(--dsw-alias-label-tertiary); cursor: pointer; }
.gz-search-text { flex: 1 1 200px; min-width: 0; font-size: 12px; color: var(--dsw-alias-label-secondary); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }

.gz-plain-list { display: flex; flex-direction: column; gap: 4px; font-size: 13px; }
.gz-plain-list li { display: flex; gap: 8px; flex-wrap: wrap; }

.gz-endpoints { border-top: 1px dashed var(--dsw-alias-border-l1); padding-top: 8px; }
.gz-endpoints-summary { cursor: pointer; font-size: 12px; color: var(--dsw-alias-label-tertiary); list-style: none; }
.gz-endpoints-summary::-webkit-details-marker { display: none; }
.gz-endpoints-summary::before { content: "▸ "; }
.gz-endpoints[open] .gz-endpoints-summary::before { content: "▾ "; }
.gz-endpoint-list { display: flex; flex-direction: column; gap: 4px; margin-top: 8px; }
.gz-endpoint { display: flex; align-items: baseline; gap: 8px; flex-wrap: wrap; font-size: 12px; }
.gz-endpoint-method { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 11px; color: var(--dsw-alias-label-tertiary); min-width: 40px; }
.gz-endpoint-path { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; color: var(--dsw-alias-label-primary); overflow-wrap: anywhere; }
.gz-endpoint-use { color: var(--dsw-alias-label-tertiary); }
.gz-endpoint-state { margin-left: auto; color: var(--dsw-alias-state-warning-primary); font-size: 11px; }

.gz-stack { display: flex; flex-direction: column; gap: 14px; min-width: 0; }
.gz-list-head { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.gz-sub-title { font-size: 13px; font-weight: 600; margin: 2px 0 0; }
.gz-mcards { display: flex; flex-direction: column; gap: 8px; }
.gz-mcard { display: flex; flex-direction: column; gap: 6px; width: 100%; text-align: left; padding: 12px 14px; border: 1px solid var(--dsw-alias-border-l1); border-radius: 10px; background: var(--dsw-alias-bg-layer-1); cursor: pointer; font: inherit; color: inherit; }
.gz-mcard:hover { border-color: var(--gz-accent-line); background: var(--gz-accent-soft); }
.gz-mcard:focus-visible { outline: 2px solid var(--gz-accent); outline-offset: 1px; }
.gz-mcard.is-static { cursor: default; }
.gz-mcard.is-static:hover { background: var(--dsw-alias-bg-layer-1); border-color: var(--dsw-alias-border-l1); }
.gz-mcard-head { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.gz-mcard-title { font-weight: 600; overflow-wrap: anywhere; }
.gz-mcard-summary { display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; color: var(--dsw-alias-label-secondary); font-size: 13px; overflow-wrap: anywhere; }
.gz-mcard-meta { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; color: var(--dsw-alias-label-tertiary); font-size: 12px; }
.gz-line { border-radius: 5px; padding: 0 6px; font-size: 11px; line-height: 18px; }
.gz-line-emotion { background: color-mix(in srgb, var(--dsw-alias-state-error-primary) 14%, transparent); color: var(--dsw-alias-state-error-primary); }
.gz-line-work { background: color-mix(in srgb, var(--dsw-alias-state-business-primary) 14%, transparent); color: var(--dsw-alias-state-business-primary); }
.gz-kind { font-size: 12px; color: var(--dsw-alias-label-tertiary); }
.gz-tag { border: 1px solid var(--dsw-alias-border-l1); border-radius: 999px; padding: 0 7px; font-size: 11px; }
.gz-dot { color: var(--dsw-alias-state-warning-primary); font-size: 11px; }
.gz-pager { display: flex; align-items: center; gap: 10px; margin-top: 4px; }


.gz-affection { display: flex; flex-direction: column; gap: 14px; }
.gz-affection-head { display: flex; align-items: baseline; gap: 12px; flex-wrap: wrap; }
.gz-affection-label { font-size: 12px; color: var(--dsw-alias-label-tertiary); }
.gz-affection-level { font-size: 18px; font-weight: 600; }
.gz-affection-maslow { font-size: 12px; color: var(--dsw-alias-label-tertiary); }
.gz-affection-layout { display: flex; gap: 14px; align-items: flex-start; justify-content: center; min-width: 0; }
.gz-affection-levels { position: relative; height: 360px; min-width: 112px; font-size: 11px; color: var(--dsw-alias-label-tertiary); }
.gz-affection-lv { position: absolute; left: 0; transform: translateY(-50%); white-space: nowrap; max-width: 96px; overflow: hidden; text-overflow: ellipsis; }
.gz-affection-lv.is-current { color: var(--gz-pink); font-weight: 600; font-size: 12px; }
.gz-affection-bar-wrap { display: flex; gap: 6px; align-items: flex-start; }
.gz-affection-scale { position: relative; width: 44px; height: 360px; font-size: 11px; color: var(--dsw-alias-label-tertiary); }
.gz-affection-scale span { position: absolute; right: 0; transform: translateY(-50%); font-variant-numeric: tabular-nums; }
.gz-affection-bar { position: relative; width: 96px; height: 360px; border-radius: 14px; overflow: hidden; background: linear-gradient(to top, color-mix(in srgb, var(--gz-pink) 12%, var(--dsw-alias-bg-layer-2)) 0%, var(--dsw-alias-bg-layer-2) 100%); outline: 1px solid var(--dsw-alias-border-l1); }
.gz-affection-zero { position: absolute; left: 0; right: 0; height: 2px; background: var(--dsw-alias-label-secondary); opacity: .6; z-index: 3; }
.gz-affection-tick { position: absolute; left: 0; right: 0; height: 1px; background: var(--dsw-alias-bg-base); opacity: .45; z-index: 1; }
.gz-affection-fill { position: absolute; left: 0; right: 0; z-index: 1; }
.gz-affection-fill.is-positive { background: linear-gradient(to top, color-mix(in srgb, var(--gz-pink) 26%, transparent) 0%, var(--gz-pink) 100%); }
.gz-affection-fill.is-negative { background: linear-gradient(to bottom, color-mix(in srgb, var(--gz-pink-deep) 24%, transparent) 0%, var(--gz-pink-deep) 100%); }
.gz-affection-div { position: absolute; left: 0; right: 0; height: 1px; background: var(--dsw-alias-bg-base); opacity: .6; z-index: 2; }
.gz-affection-value { position: absolute; left: 50%; transform: translate(-50%, -50%); z-index: 3; font-size: 16px; font-weight: 700; color: var(--dsw-alias-bg-base); text-shadow: 0 1px 3px color-mix(in srgb, var(--dsw-alias-label-primary) 60%, transparent); z-index: 4; }
.gz-affection-history { display: flex; flex-direction: column; gap: 6px; }
.gz-affection-item { border: 1px solid var(--dsw-alias-border-l1); border-radius: 8px; padding: 9px 11px; }
.gz-affection-line { display: flex; align-items: baseline; gap: 10px; flex-wrap: wrap; font-size: 13px; }
.gz-affection-change { font-weight: 700; color: var(--dsw-alias-state-success-primary); font-variant-numeric: tabular-nums; }
.gz-affection-change.is-down { color: var(--dsw-alias-state-error-primary); }
.gz-affection-reason { font-size: 12px; color: var(--dsw-alias-label-secondary); overflow-wrap: anywhere; }
.gz-affection-range { font-size: 12px; color: var(--dsw-alias-label-secondary); font-variant-numeric: tabular-nums; }
.gz-affection-source { margin-left: auto; font-size: 10px; line-height: 16px; padding: 0 7px; border-radius: 999px; border: 1px solid var(--dsw-alias-border-l1); color: var(--dsw-alias-label-tertiary); white-space: nowrap; }

.gz-drawer-root { position: fixed; inset: 0; z-index: 1100; }
.gz-drawer-mask { position: absolute; inset: 0; background: var(--dsw-alias-bg-mask-1); }
.gz-drawer { position: absolute; top: 0; right: 0; bottom: 0; width: min(560px, 94vw); background: var(--dsw-alias-bg-base); border-left: 1px solid var(--dsw-alias-border-l1); padding: 20px; overflow: auto; box-shadow: var(--dsw-elevation-panel); display: flex; flex-direction: column; gap: 12px; }
.gz-drawer-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 12px; border-bottom: 1px solid var(--dsw-alias-border-l1); padding-bottom: 10px; }
.gz-drawer-title { font-size: 17px; font-weight: 600; overflow-wrap: anywhere; }
.gz-drawer-close { border: 0; background: transparent; font-size: 20px; line-height: 1; cursor: pointer; color: var(--dsw-alias-label-tertiary); padding: 2px 6px; }
.gz-drawer-close:focus-visible { outline: 2px solid var(--gz-accent); outline-offset: 1px; }
.gz-drawer-body { display: flex; flex-direction: column; gap: 12px; }
.gz-drawer-text { white-space: pre-wrap; overflow-wrap: anywhere; border: 1px solid var(--dsw-alias-border-l1); border-radius: 8px; background: var(--dsw-alias-bg-layer-2); padding: 10px 12px; font-size: 13px; }
.gz-drawer-line { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.gz-drawer-kv { display: flex; flex-direction: column; }
.gz-drawer-reviews { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
.gz-rev { font-size: 12px; color: var(--dsw-alias-label-tertiary); border-bottom: 1px dashed var(--dsw-alias-border-l1); padding: 6px 0; overflow-wrap: anywhere; }

.gz-window-list { display: flex; flex-direction: column; gap: 8px; }
.gz-window { border: 1px solid var(--dsw-alias-border-l1); border-left-width: 4px; border-radius: 9px; padding: 10px 12px; display: flex; gap: 10px; align-items: center; flex-wrap: wrap; background: var(--dsw-alias-bg-layer-1); }
.gz-window.gz-phase-active { border-left-color: var(--dsw-alias-state-success-primary); }
.gz-window.gz-phase-upcoming { border-left-color: var(--dsw-alias-state-business-primary); }
.gz-window.gz-phase-past { border-left-color: var(--dsw-alias-label-tertiary); opacity: .85; }
.gz-window-label { font-weight: 600; }
.gz-window-time { color: var(--dsw-alias-label-tertiary); font-size: 12px; }

.gz-days { display: flex; flex-direction: column; gap: 12px; }
.gz-day-date { font-size: 13px; color: var(--dsw-alias-label-secondary); border-bottom: 1px solid var(--dsw-alias-border-l1); padding-bottom: 4px; margin: 0 0 6px; font-weight: 500; }
.gz-day-card { display: flex; align-items: center; gap: 8px; padding: 4px 2px; font-size: 13px; }
.gz-day-title { overflow-wrap: anywhere; }
.gz-dot-mark { width: 8px; height: 8px; border-radius: 50%; flex: 0 0 auto; background: var(--dsw-alias-label-tertiary); }
.gz-dot-mark.gz-line-emotion { background: var(--dsw-alias-state-error-primary); }
.gz-dot-mark.gz-line-work { background: var(--dsw-alias-state-business-primary); }

.gz-conflict-list { display: flex; flex-direction: column; gap: 8px; }
.gz-conflict { border: 1px solid var(--dsw-alias-border-l1); border-radius: 9px; background: var(--dsw-alias-bg-layer-1); overflow: hidden; }
.gz-conflict summary { cursor: pointer; padding: 10px 12px; list-style: none; }
.gz-conflict summary::-webkit-details-marker { display: none; }
.gz-conflict-summary { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
.gz-conflict-side { display: inline-flex; align-items: center; gap: 6px; min-width: 0; }
.gz-conflict-title { font-weight: 600; overflow-wrap: anywhere; }
.gz-conflict-arrow { color: var(--dsw-alias-label-tertiary); }
.gz-similarity { margin-left: auto; font-size: 12px; color: var(--dsw-alias-state-warning-primary); font-variant-numeric: tabular-nums; }
.gz-conflict-body { padding: 0 12px 12px; }
.gz-conflict-pair { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; }
.gz-conflict-card { border: 1px solid var(--dsw-alias-border-l1); border-radius: 8px; padding: 10px; background: var(--dsw-alias-bg-layer-2); min-width: 0; }
.gz-conflict-cardtitle { font-size: 13px; margin: 6px 0; overflow-wrap: anywhere; font-weight: 600; }
.gz-conflict-text { font-size: 13px; white-space: pre-wrap; overflow-wrap: anywhere; max-height: 220px; overflow: auto; }

.gz-log-list { display: flex; flex-direction: column; gap: 6px; }
.gz-log { border: 1px solid var(--dsw-alias-border-l1); border-radius: 8px; padding: 9px 11px; background: var(--dsw-alias-bg-layer-1); }
.gz-log.is-fail { border-color: color-mix(in srgb, var(--dsw-alias-state-error-primary) 45%, var(--dsw-alias-border-l1)); background: color-mix(in srgb, var(--dsw-alias-state-error-primary) 6%, transparent); }
.gz-log-head { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.gz-log-time { color: var(--dsw-alias-label-tertiary); font-size: 12px; font-variant-numeric: tabular-nums; }
.gz-log-action { font-weight: 600; font-size: 13px; }
.gz-log-result { font-size: 11px; border-radius: 5px; padding: 0 6px; background: color-mix(in srgb, var(--dsw-alias-state-success-primary) 14%, transparent); color: var(--dsw-alias-state-success-primary); }
.gz-log-result.is-fail { background: color-mix(in srgb, var(--dsw-alias-state-error-primary) 14%, transparent); color: var(--dsw-alias-state-error-primary); }
.gz-log-target { font-size: 12px; color: var(--dsw-alias-label-tertiary); overflow-wrap: anywhere; }
.gz-log-detail { font-size: 12px; color: var(--dsw-alias-label-tertiary); margin-top: 4px; overflow-wrap: anywhere; }
.gz-log-group { padding: 0; }
.gz-log-group summary { cursor: pointer; padding: 9px 11px; list-style: none; }
.gz-log-group summary::-webkit-details-marker { display: none; }
.gz-log-group[open] summary { border-bottom: 1px solid var(--dsw-alias-border-l1); }
.gz-log-children { padding: 8px 11px 10px; display: flex; flex-direction: column; gap: 6px; }
.gz-log-child { display: flex; gap: 10px; flex-wrap: wrap; font-size: 12px; align-items: baseline; }
.gz-log-child.is-fail { color: var(--dsw-alias-state-error-primary); }
.gz-log-query { font-weight: 600; }

.gz-table { width: 100%; border-collapse: collapse; font-size: 13px; }
.gz-table th, .gz-table td { text-align: left; padding: 9px 10px; border-bottom: 1px solid var(--dsw-alias-border-l1); vertical-align: top; }
.gz-table th { color: var(--dsw-alias-label-tertiary); font-weight: 500; font-size: 12px; }
.gz-table tr:last-child td { border-bottom: 0; }
.gz-edit-row { display: flex; gap: 8px; flex-wrap: wrap; align-items: center; padding: 10px; background: var(--dsw-alias-bg-layer-2); border-radius: 8px; margin: 8px 0; }
.gz-edit-row .gz-input { flex: 1 1 150px; max-width: 220px; }

.gz-banner-ok { border-color: var(--dsw-alias-state-success-primary); color: var(--dsw-alias-state-success-primary); }

.gz-settings { display: flex; flex-direction: column; }
.gz-setting { display: grid; grid-template-columns: minmax(140px, 220px) minmax(120px, 240px) minmax(0, 1fr); gap: 8px 14px; align-items: center; padding: 10px 0; border-bottom: 1px dashed var(--dsw-alias-border-l1); }
.gz-setting:last-child { border-bottom: 0; }
.gz-setting-name { font-size: 13px; }
.gz-setting-hint { font-size: 11px; color: var(--dsw-alias-label-tertiary); }
.gz-setting-toggle { display: inline-flex; align-items: center; gap: 6px; font-size: 12px; color: var(--dsw-alias-label-secondary); }
.gz-setting .gz-input, .gz-setting .gz-select { max-width: 240px; }
.gz-setting.is-wide { grid-template-columns: 1fr; gap: 8px; align-items: stretch; }
.gz-setting.is-wide .gz-textarea { width: 100%; min-height: 0; overflow-y: auto; resize: vertical; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 12px; line-height: 1.6; }
.gz-setting.is-disabled { opacity: .55; }
.gz-setting-notice { margin-top: 10px; font-size: 12px; color: var(--dsw-alias-label-tertiary); }

.gz-toast { position: fixed; right: 20px; bottom: 20px; z-index: 60; display: flex; gap: 10px; align-items: flex-start; max-width: min(440px, 90vw); padding: 9px 12px; border-radius: 9px; font-size: 13px; background: var(--dsw-alias-bg-base); color: var(--dsw-alias-label-primary); border: 0; box-shadow: var(--dsw-elevation-panel); }
.gz-toast-x { border: 0; background: transparent; color: var(--dsw-alias-label-tertiary); font-size: 16px; line-height: 1; cursor: pointer; padding: 0 2px; }

.gz-dock-wrap { position: relative; display: inline-flex; max-width: 100%; }
.gz-dock { display: inline-flex; align-items: center; gap: 8px; padding: 0; border-radius: 0; border: 0; background: transparent; font-size: 11px; color: var(--dsw-alias-label-tertiary); max-width: 100%; }
.gz-dock-label { font-size: 11px; white-space: nowrap; }
.gz-dock-value { font-size: 11px; font-weight: 600; color: var(--dsw-alias-label-primary); max-width: 200px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.gz-dock-name { font: inherit; font-size: 11px; font-weight: 600; padding: 4px 8px; min-height: 24px; border-radius: 999px; border: 0; background: transparent; color: var(--dsw-alias-label-primary); cursor: pointer; max-width: 200px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; text-align: left; }
.gz-dock-name:hover { background: var(--dsw-alias-interactive-bg-hover); }
.gz-dock-name:focus-visible { outline: 2px solid var(--gz-accent); outline-offset: 1px; }
.gz-dock-clear { font: inherit; font-size: 11px; line-height: 1; width: 24px; height: 24px; display: inline-flex; align-items: center; justify-content: center; border-radius: 999px; border: 0; background: transparent; color: var(--dsw-alias-label-tertiary); cursor: pointer; }
.gz-dock-clear:hover { color: var(--dsw-alias-state-error-primary); }
.gz-dock-clear:focus-visible { outline: 2px solid var(--gz-accent); outline-offset: 1px; }
.gz-dock-chip { font: inherit; font-size: 11px; height: 24px; min-width: 44px; padding: 0 10px; border-radius: 999px; border: 1px solid var(--dsw-alias-border-l1); background: transparent; color: var(--dsw-alias-label-secondary); cursor: pointer; }
.gz-dock-chip:hover { background: var(--dsw-alias-interactive-bg-hover); }
.gz-dock-chip:focus-visible { outline: 2px solid var(--gz-accent); outline-offset: 1px; }
.gz-dock-chip.is-on { border-color: var(--gz-accent); background: var(--gz-accent); color: var(--dsw-alias-bg-base); font-weight: 600; }
.gz-dock-chip:disabled, .gz-dock-name:disabled, .gz-dock-clear:disabled { opacity: .5; cursor: default; }
.gz-dock-note { color: var(--dsw-alias-state-error-primary); max-width: 220px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }

/* 下拉面板。挂在触发它的容器里，absolute 贴在容器上方，宽度跟着容器走。 */
.gz-pop { position: absolute; bottom: calc(100% + 6px); left: 0; z-index: 30; box-sizing: border-box; width: min(280px, 100%); max-height: min(60vh, 360px); overflow-y: auto; overflow-x: hidden; padding: 4px; border-radius: 12px; border: 1px solid var(--dsw-alias-border-l1); background: var(--dsw-alias-bg-layer-1); color: var(--dsw-alias-label-primary); box-shadow: var(--dsw-elevation-panel); }
.gz-pop::-webkit-scrollbar { width: 8px; }
.gz-pop-list { display: flex; flex-direction: column; gap: 0; padding: 0; min-height: 0; }
.gz-pop-item { font: inherit; font-size: 13px; text-align: left; min-height: 48px; padding: 0 12px; border: 0; border-bottom: 1px solid var(--dsw-alias-border-l1); border-radius: 0; background: transparent; color: inherit; cursor: pointer; display: flex; align-items: center; gap: 12px; min-width: 0; position: relative; }
.gz-pop-item:last-child { border-bottom: 0; }
.gz-pop-item:hover { background: var(--dsw-alias-interactive-bg-hover); }
.gz-pop-item:focus-visible { outline: 2px solid var(--gz-accent); outline-offset: -2px; }
.gz-pop-item.is-on { color: var(--dsw-alias-label-primary); background: var(--gz-accent-soft); box-shadow: inset 3px 0 0 var(--gz-accent); }
.gz-pop-item.is-special { border-bottom-width: 2px; border-bottom-color: var(--dsw-alias-border-l2); }
.gz-pop-item:disabled { opacity: .5; cursor: default; }
.gz-pop-item-name { flex: 1 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.gz-pop-item-side { flex: 0 0 auto; font-size: 11px; color: var(--dsw-alias-label-tertiary); }
.gz-pop-note { font-size: 12px; color: var(--dsw-alias-label-tertiary); padding: 8px 10px; }
.gz-pop-failure { font-size: 12px; color: var(--dsw-alias-state-error-primary); overflow-wrap: anywhere; padding: 8px 10px; }

.gz-hero-wrap { position: relative; display: inline-flex; }
.gz-hero { font: inherit; font-size: 12px; display: inline-flex; align-items: center; gap: 6px; padding: 4px 10px; border-radius: 999px; border: 1px solid var(--dsw-alias-border-l1); background: transparent; color: var(--dsw-alias-label-secondary); cursor: pointer; max-width: 280px; min-width: 0; }
.gz-hero:hover { background: var(--dsw-alias-interactive-bg-hover); }
.gz-hero:focus-visible { outline: 2px solid var(--gz-accent); outline-offset: 1px; }
.gz-hero-label { flex: 0 0 auto; color: var(--dsw-alias-label-tertiary); }
.gz-hero-name { flex: 0 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.gz-hero-caret { flex: 0 0 auto; }

@media (min-width: 1080px) {
  .gz-layout { grid-template-columns: 190px minmax(0, 1fr); gap: 36px; }
  .gz-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .gz-stats { grid-template-columns: repeat(auto-fit, minmax(170px, 1fr)); }
  .gz-split { grid-template-columns: 280px minmax(0, 1fr); }
  .gz-affection-layout { gap: 22px; }
}

@media (max-width: 720px) {
  .gz-layout { grid-template-columns: 1fr; gap: 10px; }
  .gz-nav { flex-direction: row; flex-wrap: wrap; position: static; border-bottom: 1px solid var(--dsw-alias-border-l1); padding-bottom: 4px; }
  .gz-nav-item { border-left: 0; border-bottom: 2px solid transparent; border-radius: 6px 6px 0 0; }
  .gz-nav-item.is-on { border-left: 0; border-bottom-color: var(--gz-accent); }
  .gz-split { grid-template-columns: 1fr; }
  .gz-conflict-pair { grid-template-columns: 1fr; }
  .gz-drawer { width: 100%; }
  .gz-setting { grid-template-columns: 1fr; gap: 6px; }
  .gz-persona-line { grid-template-columns: 1fr; gap: 6px; }
  .gz-persona-meta { justify-content: flex-start; min-width: 0; }
  .gz-affection-levels { min-width: 92px; }
  .gz-affection-bar { width: 76px; }
  .gz-day-row { grid-template-columns: 84px minmax(0, 1fr); }
  .gz-day-row .gz-bar { display: none; }
  .gz-day-source { display: none; }
}
@media (prefers-reduced-motion: reduce) {
  .gz * { transition: none !important; animation: none !important; }
}
`

      /**
       * 样式只注入一次，随模块加载执行。
       *
       * 以前这张样式表挂在设置页 Panel 的组件树里，没打开设置页时文档里根本没有
       * <style>，聊天页的小条与浮层就成了裸文本、跑到页面顶上、没有遮罩。
       * 现在提到模块加载时，任何席位一渲染都有样式。按 id 幂等，重复加载不插第二份。
       */
      function injectStyles() {
        if (typeof document === 'undefined' || document === null) return
        if (document.getElementById(STYLE_ID) !== null) return
        const head = document.head || document.documentElement
        if (head === null || head === undefined) return
        const style = document.createElement('style')
        style.id = STYLE_ID
        style.textContent = CSS
        head.appendChild(style)
      }

      injectStyles()

      // ── 注册 ────────────────────────────────────────────────

      /** 需要的客户端服务。slots 给插槽注册表，locale 拿不到也不影响中文界面。 */
      const inject = ['slots', 'locale']

      function apply(ctx) {
        // 先保证样式到位。小条与浮层不在设置页里，不能等 Panel 挂载才注入。
        injectStyles()
        if (ctx === null || ctx === undefined) return
        if (ctx.slots === null || ctx.slots === undefined || typeof ctx.slots.register !== 'function') return

        // 设置页分区。
        ctx.slots.inject('settings.section', () =>
          ctx.slots.register(
            {
              name: 'settings.section',
              id: 'guizang',
              order: 40,
              label: () => '归藏',
              inject: () => ({}),
            },
            Panel,
          ),
        )

        // 输入框上方的小条。会话 id 由插槽 props 给，拿不到就只显示状态。
        ctx.slots.inject('conversation.composer.dock', () =>
          ctx.slots.register(
            {
              name: 'conversation.composer.dock',
              id: 'guizang-dock',
              order: 60,
            },
            PersonaDock,
          ),
        )

        // 新会话起始页的 chip。老宿主没有这个插槽时 inject 不回调，别处照常工作。
        ctx.slots.inject('conversation.hero.options', () =>
          ctx.slots.register(
            {
              name: 'conversation.hero.options',
              id: 'guizang-hero',
              order: 40,
            },
            PersonaHeroChip,
          ),
        )
      }

      exports.apply = apply
      exports.inject = inject
      exports.Panel = Panel
      exports.Overview = Overview
      exports.Persona = Persona
      exports.Memory = Memory
      exports.AffectionBlock = AffectionBlock
      exports.CardsBlock = CardsBlock
      exports.TimelineBlock = TimelineBlock
      exports.ArchiveBlock = ArchiveBlock
      exports.ConflictsBlock = ConflictsBlock
      exports.LogsBlock = LogsBlock
      exports.WindowsBlock = WindowsBlock
      exports.SettingsBlock = SettingsBlock
      exports.TransferBlock = TransferBlock
      exports.Mood = Mood
      exports.Diary = Diary
      exports.PersonaDock = PersonaDock
      exports.PersonaPickerMenu = PersonaPickerMenu
      exports.PersonaHeroChip = PersonaHeroChip
      exports.API_ROOT = API_ROOT
      exports.ENDPOINTS = ENDPOINTS
      return module.exports
    },
  })
}
