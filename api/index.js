/**
 * Yahoo Finance Proxy - Vercel Serverless Function
 * 
 * 解决阿里云国内节点无法直接访问 Yahoo Finance 的问题
 * 部署到 Vercel 后，用 xxx.vercel.app 作为中转地址
 * 
 * 调用格式（与现有云函数完全兼容）：
 *   分红: /?symbol=0883.HK&type=dividend&range=5y&interval=3mo
 *   股价: /?symbol=AAPL&type=price
 * 
 * 自动处理：
 *   - 港股 symbol 前导0补齐（883.HK → 0883.HK）
 *   - Yahoo 返回 HTML 拦截页时返回错误 JSON
 *   - CORS 跨域支持
 */

const https = require('https')

/**
 * 港股 symbol 补前导0
 * 规则：数字部分不足5位 → 前面补0到4位 + .HK
 * 例如：883.HK → 0883.HK，700.HK → 00700.HK
 */
function normalizeSymbol(symbol) {
  if (!symbol) return ''
  const hkMatch = symbol.match(/^(\d+)\.HK$/i)
  if (hkMatch) {
    const code = hkMatch[1].padStart(4, '0')
    return code + '.HK'
  }
  return symbol.toUpperCase()
}

/**
 * 发起 HTTPS GET 请求
 */
function httpsGet(url, timeout = 15000) {
  return new Promise((resolve, reject) => {
    const req = https.get(url, { timeout, headers: { 'User-Agent': 'Mozilla/5.0' } }, (res) => {
      // 处理重定向
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        httpsGet(res.headers.location, timeout).then(resolve).catch(reject)
        return
      }
      let data = ''
      res.on('data', chunk => { data += chunk })
      res.on('end', () => resolve({ status: res.statusCode, body: data }))
    })
    req.on('error', reject)
    req.on('timeout', () => { req.destroy(); reject(new Error('请求超时')) })
  })
}

module.exports = async function handler(req, res) {
  // OPTIONS 预检
  if (req.method === 'OPTIONS') {
    return res.status(200).end()
  }

  const { symbol, type, range = '5y', interval = '3mo' } = req.query || {}

  if (!symbol) {
    return res.status(400).json({ error: '缺少 symbol 参数' })
  }

  const normalizedSymbol = normalizeSymbol(symbol)

  try {
    let yahooUrl

    if (type === 'price') {
      // 获取当前股价
      yahooUrl = `https://query2.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(normalizedSymbol)}?range=1d&interval=1m`
    } else {
      // 获取分红历史（type=dividend 或其他）
      yahooUrl = `https://query2.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(normalizedSymbol)}?range=${encodeURIComponent(range)}&interval=${encodeURIComponent(interval)}&events=div`
    }

    const response = await httpsGet(yahooUrl, 20000)

    // Yahoo 返回的不是 JSON（被拦截了）
    if (!response.body.startsWith('{') && !response.body.startsWith('[')) {
      console.error('Yahoo 返回非JSON内容，可能被拦截')
      return res.status(502).json({
        error: 'Yahoo Finance 返回非JSON响应，可能被拦截',
        symbol: normalizedSymbol,
        status: response.status
      })
    }

    const data = JSON.parse(response.body)

    // Yahoo 返回错误
    if (data.chart && data.chart.error) {
      return res.status(200).json({
        error: data.chart.error.description || 'Yahoo Finance 返回错误',
        code: data.chart.error.code,
        symbol: normalizedSymbol
      })
    }

    return res.status(200).json(data)

  } catch (err) {
    console.error('代理请求失败:', err.message)
    return res.status(500).json({
      error: '代理请求失败: ' + err.message,
      symbol: normalizedSymbol
    })
  }
}
