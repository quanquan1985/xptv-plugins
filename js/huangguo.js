const UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_2 like Mac OS X) AppleWebKit/604.1.14 (KHTML, like Gecko)'
const COVER_PROXY = 'https://jiexi.zhebang2020.top/api/img/hg?u='
const PUBLISH_PAGES = ['https://huangguoai.pages.dev/', 'https://huang-guo.pages.dev/']
const LIST_SIZE = 20

let appConfig = {
    ver: 20261205,
    title: '黄果短剧',
    site: 'https://huangguoai.com',
}

let activeSite = appConfig.site
let mirrorTried = false

function buildHeaders(site, extra) {
    let base = (site || activeSite || appConfig.site).replace(/\/+$/, '')
    return Object.assign(
        {
            'User-Agent': UA,
            Referer: base + '/',
        },
        extra || {}
    )
}

function unwrapEnvelope(raw) {
    let body = argsify(raw)
    if (body && typeof body === 'object' && !Array.isArray(body) && typeof body.status === 'number') {
        if (body.status !== 1) {
            throw new Error(body.msg || '接口返回失败')
        }
        return body.data !== undefined ? body.data : null
    }
    return body
}

function parseMirrorsFromJs(js) {
    let urlsMatch = js.match(/(?:var|let|const)\s+urls\s*=\s*\[([^\]]*)\]/)
    let subsMatch = js.match(/(?:var|let|const)\s+subdomains\s*=\s*\[([^\]]*)\]/)
    let extractStrings = (str) => {
        if (!str) return []
        let out = []
        let re = /['"]([^'"]+)['"]/g
        let m
        while ((m = re.exec(str))) {
            let v = m[1].trim().replace(/\/+$/, '').toLowerCase()
            if (v) out.push(v)
        }
        return out
    }
    let domains = extractStrings(urlsMatch ? urlsMatch[1] : '')
    let subs = extractStrings(subsMatch ? subsMatch[1] : '')
    let hosts = []
    let seen = new Set()
    domains.forEach((d) => {
        if (!d.includes('.') || d.endsWith('huangguoai.ai')) return
        let list = subs.length ? subs.map((s) => `${s}.${d}`) : [d]
        list.forEach((h) => {
            if (!seen.has(h)) {
                seen.add(h)
                hosts.push('https://' + h)
            }
        })
    })
    return hosts
}

async function discoverMirror() {
    if (mirrorTried) return activeSite
    mirrorTried = true
    for (let i = 0; i < PUBLISH_PAGES.length; i++) {
        let page = PUBLISH_PAGES[i]
        try {
            const pageRes = await $fetch.get(page, { headers: { 'User-Agent': UA } })
            let html = typeof pageRes.data === 'string' ? pageRes.data : ''
            let scriptMatch = html.match(/<script[^>]+src=['"]([^'"]*publish\.js[^'"]*)['"]/i)
            if (!scriptMatch) continue
            let src = scriptMatch[1].trim()
            let origin = page.replace(/\/+$/, '')
            let scriptUrl = /^https?:\/\//i.test(src)
                ? src
                : origin + (src.startsWith('/') ? src : '/' + src.replace(/^\.\//, ''))
            const jsRes = await $fetch.get(scriptUrl, { headers: { 'User-Agent': UA } })
            let hosts = parseMirrorsFromJs(typeof jsRes.data === 'string' ? jsRes.data : '')
            for (let j = 0; j < Math.min(hosts.length, 4); j++) {
                try {
                    const probe = await $fetch.get(hosts[j] + '/api/videos?page=1&size=1', {
                        headers: buildHeaders(hosts[j]),
                    })
                    let d = unwrapEnvelope(probe.data)
                    if (d && Array.isArray(d.items) && d.items.length > 0) {
                        activeSite = hosts[j]
                        return activeSite
                    }
                } catch (_) {}
            }
        } catch (_) {}
    }
    return activeSite
}

async function apiGet(path) {
    try {
        const { data } = await $fetch.get(activeSite + path, {
            headers: buildHeaders(activeSite),
        })
        return unwrapEnvelope(data)
    } catch (err) {
        let nextSite = await discoverMirror()
        if (nextSite !== activeSite) {
            activeSite = nextSite
        }
        const { data } = await $fetch.get(activeSite + path, {
            headers: buildHeaders(activeSite),
        })
        return unwrapEnvelope(data)
    }
}

async function apiPost(path, payload) {
    let objBody = payload && typeof payload === 'object' ? payload : {}
    let headers = buildHeaders(activeSite, { 'Content-Type': 'application/json' })
    let attempts = [
        () => $fetch.post(activeSite + path, objBody, { headers }),
        () => $fetch.post(activeSite + path, '', { headers }),
        () => $fetch.post(activeSite + path, JSON.stringify(objBody), { headers }),
    ]
    let lastErr = null
    for (let i = 0; i < attempts.length; i++) {
        try {
            const { data } = await attempts[i]()
            return unwrapEnvelope(data)
        } catch (err) {
            lastErr = err
        }
    }
    let nextSite = await discoverMirror()
    if (nextSite !== activeSite) {
        activeSite = nextSite
        headers = buildHeaders(activeSite, { 'Content-Type': 'application/json' })
        const { data } = await $fetch.post(activeSite + path, objBody, { headers })
        return unwrapEnvelope(data)
    }
    throw lastErr || new Error('POST 请求失败')
}

function formatCover(url) {
    if (!url || typeof url !== 'string' || !/^https?:\/\//i.test(url.trim())) return ''
    return COVER_PROXY + encodeURIComponent(url.trim())
}

function formatRemarks(v) {
    let parts = []
    let count = Number(v.episode_count) || 0
    let total = Number(v.total_episodes) || 0
    if (v.is_finished === true || v.is_finished === 1) {
        parts.push(total > 0 ? `全${total}集` : count > 0 ? `全${count}集` : '已完结')
    } else if (count > 0) {
        parts.push(`更新至${count}集`)
    }
    let score = Number(v.score)
    if (Number.isFinite(score) && score > 0) {
        parts.push(`${score.toFixed(1)}分`)
    }
    if (!parts.length && Array.isArray(v.tags) && v.tags.length) {
        parts.push(v.tags.slice(0, 2).join('/'))
    }
    return parts.join(' · ')
}

function mapCard(v) {
    let id = v.id !== undefined ? v.id : v.video_id
    return {
        vod_id: `${id}`,
        vod_name: v.title || `作品 ${id}`,
        vod_pic: formatCover(v.cover),
        vod_remarks: formatRemarks(v),
        vod_pubdate: v.created_at || '',
        vod_content: v.description || v.desc || '',
        ext: {
            id: `${id}`,
        },
    }
}

async function getConfig() {
    let config = appConfig
    config.tabs = await getTabs()
    return jsonify(config)
}

async function getTabs() {
    return [
        { id: 'all', name: '全部短剧', ext: { id: 'all' }, ui: 1 },
        { id: 'hot', name: '热门榜单', ext: { id: 'hot' }, ui: 1 },
        { id: 'ai-duanju', name: 'AI 短剧', ext: { id: 'ai-duanju' }, ui: 1 },
        { id: 'ai-manju', name: 'AI 漫剧', ext: { id: 'ai-manju' }, ui: 1 },
    ]
}

async function getCards(ext) {
    ext = argsify(ext)
    let cards = []
    let { id = 'all', page = 1 } = ext

    try {
        if (id === 'hot') {
            if (Number(page) > 1) return jsonify({ list: [] })
            let data = await apiGet('/api/ranks/hot')
            let list = Array.isArray(data) ? data : (data && Array.isArray(data.items) ? data.items : [])
            list.forEach((e) => {
                if (e && (e.id || e.video_id)) cards.push(mapCard(e))
            })
            return jsonify({ list: cards })
        }

        let path = id === 'all'
            ? `/api/videos?page=${page}&size=${LIST_SIZE}`
            : `/api/videos/category/${encodeURIComponent(id)}?page=${page}&size=${LIST_SIZE}`

        let data = await apiGet(path)
        let list = data && Array.isArray(data.items) ? data.items : []
        list.forEach((e) => {
            if (e && (e.id || e.video_id)) cards.push(mapCard(e))
        })

        return jsonify({
            list: cards,
        })
    } catch (error) {
        $print(error)
        return jsonify({ list: [] })
    }
}

async function getTracks(ext) {
    ext = argsify(ext)
    let tracks = []
    let id = ext.id

    let data = await apiGet(`/api/videos/${encodeURIComponent(id)}`)
    let raw = Array.isArray(data && data.episodes) ? data.episodes : []
    if (!raw.length) {
        let count = Math.min(Number(data && data.episode_count) || 0, 5000)
        for (let i = 1; i <= count; i++) {
            raw.push({ ep_num: i })
        }
    }

    let seen = new Set()
    raw.forEach((e) => {
        if (!e || typeof e !== 'object') return
        let ep = Number(e.ep_num)
        if (!Number.isInteger(ep) || ep <= 0 || seen.has(ep)) return
        seen.add(ep)
        let title = typeof e.title === 'string' && e.title.trim() ? e.title.trim() : `第${ep}集`
        tracks.push({
            name: title,
            pan: '',
            ext: {
                id: `${id}`,
                ep,
            },
        })
    })

    return jsonify({
        list: [
            {
                title: '正片',
                tracks,
            },
        ],
    })
}

async function getPlayinfo(ext) {
    ext = argsify(ext)
    let id = ext.id
    let ep = ext.ep || 1

    let info = null
    try {
        info = await apiPost(`/api/videos/${encodeURIComponent(id)}/episodes/${ep}/playback`, {})
    } catch (_) {}

    let streams = (info && info.streams && typeof info.streams === 'object') ? info.streams : {}
    let mainUrl = (info && typeof info.video_url === 'string' && info.video_url.trim()) ||
        (typeof streams.main === 'string' && streams.main.trim()) || ''
    let hevcUrl = (info && typeof info.video_url_hevc === 'string' && info.video_url_hevc.trim()) ||
        (typeof streams.hevc === 'string' && streams.hevc.trim()) || ''

    if (!mainUrl && !hevcUrl) {
        let fallback = await apiGet(`/api/videos/${encodeURIComponent(id)}/play?ep=${ep}&page_texts=0`)
        let fStreams = (fallback && fallback.streams && typeof fallback.streams === 'object') ? fallback.streams : {}
        mainUrl = (fallback && typeof fallback.video_url === 'string' && fallback.video_url.trim()) ||
            (typeof fStreams.main === 'string' && fStreams.main.trim()) || ''
        hevcUrl = (fallback && typeof fallback.video_url_hevc === 'string' && fallback.video_url_hevc.trim()) ||
            (typeof fStreams.hevc === 'string' && fStreams.hevc.trim()) || ''
        if (!info) info = fallback
    }

    let playUrl = mainUrl || hevcUrl
    if (!playUrl) {
        throw new Error('未获取到有效播放地址')
    }

    let playHeaders = buildHeaders(activeSite)
    return jsonify({
        urls: [playUrl],
        headers: [playHeaders],
    })
}

async function search(ext) {
    ext = argsify(ext)
    let cards = []

    const text = encodeURIComponent(ext.text || '')
    const page = ext.page || 1
    if (!text) return jsonify({ list: [] })

    try {
        let data = await apiGet(`/api/search?q=${text}&type=video&page=${page}&size=${LIST_SIZE}`)
        let list = data && Array.isArray(data.items) ? data.items : []
        list.forEach((e) => {
            if (e && (e.id || e.video_id)) cards.push(mapCard(e))
        })

        return jsonify({
            list: cards,
        })
    } catch (error) {
        $print(error)
        return jsonify({ list: [] })
    }
}
