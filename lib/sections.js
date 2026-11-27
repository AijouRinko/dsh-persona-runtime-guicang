// 系统提示六段。全部排在 DSH 内置段之后，order 从 10300 起。
//
// 内置段最大 order 是 10200（部署人设后缀），10300 往后是空地。
// 段内按稳定度排，后缀最稳，人设居中，事件、心情、好感放最后，改哪段只让后面的内容重算。
// 六段全部用函数文本，每次组装重新求值，返回空串的段被注册表丢弃。

export const SECTION_ORDERS = {
  SUFFIX: 10300,
  MEMORY_RULE: 10310,
  PERSONA: 10320,
  EVENTS: 10330,
  MOOD: 10340,
  AFFECTION: 10350,
}

export const SECTION_NAMES = {
  suffix: 'guizang:suffix',
  memory: 'guizang:memory-rule',
  prefix: 'guizang:prefix',
  events: 'guizang:events',
  mood: 'guizang:mood',
  affection: 'guizang:affection',
}

const ORDER_OF = {
  suffix: SECTION_ORDERS.SUFFIX,
  memory: SECTION_ORDERS.MEMORY_RULE,
  prefix: SECTION_ORDERS.PERSONA,
  events: SECTION_ORDERS.EVENTS,
  mood: SECTION_ORDERS.MOOD,
  affection: SECTION_ORDERS.AFFECTION,
}

/**
 * 挂六段。
 *
 * @param systemPrompt - DSH 的 systemPrompt 服务
 * @param providers - 六个函数，键为 suffix、memory、prefix、events、mood、affection
 * @returns 卸载函数
 */
export function mountSections(systemPrompt, providers) {
  if (systemPrompt === undefined || systemPrompt === null || typeof systemPrompt.section !== 'function') {
    return () => {}
  }
  const cleanups = []
  for (const key of Object.keys(ORDER_OF)) {
    const provide = typeof providers[key] === 'function' ? providers[key] : () => ''
    const text = (context) => {
      try {
        const value = provide(context)
        return typeof value === 'string' ? value : ''
      } catch {
        return ''
      }
    }
    try {
      const off = systemPrompt.section({
        name: SECTION_NAMES[key],
        order: ORDER_OF[key],
        text,
        interpolate: false,
      })
      if (typeof off === 'function') cleanups.push(off)
    } catch {
      // 单段挂载失败不挡其它段。
    }
  }
  let disposed = false
  return () => {
    if (disposed) return
    disposed = true
    for (const off of cleanups) {
      try {
        off()
      } catch {
        // 撤销失败继续撤下一段。
      }
    }
  }
}
